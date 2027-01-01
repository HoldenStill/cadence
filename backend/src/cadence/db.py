"""SQLite WAL-mode overlay database manager and schema initialization."""

from __future__ import annotations

import json
import sqlite3
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS task_event_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    vikunja_task_id INTEGER NOT NULL,
    radicale_event_uid TEXT NOT NULL,
    calendar_id TEXT NOT NULL,
    link_type TEXT NOT NULL CHECK (link_type IN ('time_block', 'deadline', 'related')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE(vikunja_task_id, radicale_event_uid, link_type)
);
CREATE INDEX IF NOT EXISTS idx_links_task ON task_event_links(vikunja_task_id);
CREATE INDEX IF NOT EXISTS idx_links_event ON task_event_links(radicale_event_uid);

CREATE TABLE IF NOT EXISTS event_metadata (
    radicale_event_uid TEXT PRIMARY KEY,
    color_hex TEXT,
    icon TEXT,
    notes_md TEXT,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS caldav_cache (
    calendar_url TEXT PRIMARY KEY,
    ctag TEXT NOT NULL,
    display_name TEXT,
    color_hex TEXT,
    events_json TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS ui_settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS task_metadata (
    vikunja_task_id INTEGER PRIMARY KEY,
    estimate_minutes INTEGER,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS share_feeds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    color_hex TEXT,
    default_privacy TEXT NOT NULL CHECK (default_privacy IN ('full', 'busy')) DEFAULT 'full',
    calendars_json TEXT NOT NULL DEFAULT '[]',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS external_calendars (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    radicale_calendar_id TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    color_hex TEXT NOT NULL DEFAULT '#5B8DEF',
    refresh_minutes INTEGER NOT NULL DEFAULT 60,
    enabled INTEGER NOT NULL DEFAULT 1,
    etag TEXT,
    last_modified TEXT,
    last_synced_at TEXT,
    last_error TEXT,
    events_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS external_calendar_events (
    subscription_id INTEGER NOT NULL REFERENCES external_calendars(id) ON DELETE CASCADE,
    uid TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    PRIMARY KEY (subscription_id, uid)
);
"""


class OverlayDB:
    """Thread-safe SQLite WAL overlay store."""

    def __init__(self, db_path: str | Path) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=15.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        conn.execute("PRAGMA foreign_keys=ON;")
        return conn

    def _init_schema(self) -> None:
        with self.connection() as conn:
            conn.executescript(SCHEMA_SQL)

    @contextmanager
    def connection(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            conn = self._connect()
            try:
                yield conn
                conn.commit()
            except Exception:
                conn.rollback()
                raise
            finally:
                conn.close()

    # ------------------------------------------------------------------
    # event_metadata
    # ------------------------------------------------------------------
    def get_event_metadata(self, uid: str) -> dict[str, Any] | None:
        with self.connection() as conn:
            row = conn.execute(
                "SELECT radicale_event_uid, color_hex, icon, notes_md, updated_at "
                "FROM event_metadata WHERE radicale_event_uid = ?",
                (uid,),
            ).fetchone()
            return dict(row) if row else None

    def get_all_event_metadata(self) -> dict[str, dict[str, Any]]:
        with self.connection() as conn:
            rows = conn.execute(
                "SELECT radicale_event_uid, color_hex, icon, notes_md, updated_at "
                "FROM event_metadata"
            ).fetchall()
            return {r["radicale_event_uid"]: dict(r) for r in rows}

    def upsert_event_metadata(
        self,
        uid: str,
        color_hex: str | None = None,
        icon: str | None = None,
        notes_md: str | None = None,
    ) -> dict[str, Any]:
        with self.connection() as conn:
            existing = conn.execute(
                "SELECT color_hex, icon, notes_md FROM event_metadata WHERE radicale_event_uid = ?",
                (uid,),
            ).fetchone()
            if existing:
                new_color = color_hex if color_hex is not None else existing["color_hex"]
                new_icon = icon if icon is not None else existing["icon"]
                new_notes = notes_md if notes_md is not None else existing["notes_md"]
                conn.execute(
                    "UPDATE event_metadata SET color_hex = ?, icon = ?, notes_md = ?, "
                    "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') "
                    "WHERE radicale_event_uid = ?",
                    (new_color, new_icon, new_notes, uid),
                )
            else:
                conn.execute(
                    "INSERT INTO event_metadata (radicale_event_uid, color_hex, icon, notes_md) "
                    "VALUES (?, ?, ?, ?)",
                    (uid, color_hex, icon, notes_md),
                )
            row = conn.execute(
                "SELECT radicale_event_uid, color_hex, icon, notes_md, updated_at "
                "FROM event_metadata WHERE radicale_event_uid = ?",
                (uid,),
            ).fetchone()
            return dict(row)

    def delete_event_metadata(self, uid: str) -> None:
        with self.connection() as conn:
            conn.execute("DELETE FROM event_metadata WHERE radicale_event_uid = ?", (uid,))

    # ------------------------------------------------------------------
    # task_event_links
    # ------------------------------------------------------------------
    def create_link(
        self,
        vikunja_task_id: int,
        radicale_event_uid: str,
        calendar_id: str,
        link_type: str = "time_block",
    ) -> dict[str, Any]:
        with self.connection() as conn:
            conn.execute(
                "INSERT OR IGNORE INTO task_event_links "
                "(vikunja_task_id, radicale_event_uid, calendar_id, link_type) "
                "VALUES (?, ?, ?, ?)",
                (vikunja_task_id, radicale_event_uid, calendar_id, link_type),
            )
            row = conn.execute(
                "SELECT * FROM task_event_links "
                "WHERE vikunja_task_id = ? AND radicale_event_uid = ? AND link_type = ?",
                (vikunja_task_id, radicale_event_uid, link_type),
            ).fetchone()
            return dict(row)

    def list_links(
        self,
        task_id: int | None = None,
        event_uid: str | None = None,
    ) -> list[dict[str, Any]]:
        query = "SELECT * FROM task_event_links"
        params: list[Any] = []
        clauses: list[str] = []
        if task_id is not None:
            clauses.append("vikunja_task_id = ?")
            params.append(task_id)
        if event_uid is not None:
            clauses.append("radicale_event_uid = ?")
            params.append(event_uid)
        if clauses:
            query += " WHERE " + " AND ".join(clauses)
        query += " ORDER BY id ASC"
        with self.connection() as conn:
            rows = conn.execute(query, params).fetchall()
            return [dict(r) for r in rows]

    def delete_link(self, link_id: int) -> bool:
        with self.connection() as conn:
            cur = conn.execute("DELETE FROM task_event_links WHERE id = ?", (link_id,))
            return cur.rowcount > 0

    def delete_links_for_event(self, event_uid: str) -> int:
        with self.connection() as conn:
            cur = conn.execute(
                "DELETE FROM task_event_links WHERE radicale_event_uid = ?",
                (event_uid,),
            )
            return cur.rowcount

    def delete_links_for_calendar(self, calendar_id: str) -> int:
        with self.connection() as conn:
            cur = conn.execute(
                "DELETE FROM task_event_links WHERE calendar_id = ?",
                (calendar_id,),
            )
            return cur.rowcount

    def update_links_calendar(self, event_uid: str, new_calendar_id: str) -> int:
        with self.connection() as conn:
            cur = conn.execute(
                "UPDATE task_event_links SET calendar_id = ? WHERE radicale_event_uid = ?",
                (new_calendar_id, event_uid),
            )
            return cur.rowcount

    def remove_calendar_from_share_feeds(self, calendar_id: str) -> int:
        updated = 0
        with self.connection() as conn:
            rows = conn.execute("SELECT id, calendars_json FROM share_feeds").fetchall()
            for r in rows:
                cals = json.loads(r["calendars_json"] or "[]")
                filtered = [c for c in cals if c.get("calendar_id") != calendar_id]
                if len(filtered) != len(cals):
                    conn.execute(
                        "UPDATE share_feeds SET calendars_json = ?, "
                        "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
                        (json.dumps(filtered), r["id"]),
                    )
                    updated += 1
        return updated

    def delete_links_for_task(self, task_id: int) -> int:
        with self.connection() as conn:
            conn.execute("DELETE FROM task_metadata WHERE vikunja_task_id = ?", (task_id,))
            cur = conn.execute(
                "DELETE FROM task_event_links WHERE vikunja_task_id = ?",
                (task_id,),
            )
            return cur.rowcount

    # ------------------------------------------------------------------
    # task_metadata (time estimates & suite overlay fields)
    # ------------------------------------------------------------------
    def get_all_task_metadata(self) -> dict[int, dict[str, Any]]:
        with self.connection() as conn:
            rows = conn.execute(
                "SELECT vikunja_task_id, estimate_minutes, updated_at FROM task_metadata"
            ).fetchall()
            return {int(r["vikunja_task_id"]): dict(r) for r in rows}

    def upsert_task_metadata(
        self,
        task_id: int,
        *,
        estimate_minutes: int | None = None,
    ) -> dict[str, Any]:
        with self.connection() as conn:
            conn.execute(
                "INSERT INTO task_metadata (vikunja_task_id, estimate_minutes, updated_at) "
                "VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) "
                "ON CONFLICT(vikunja_task_id) DO UPDATE SET "
                "estimate_minutes = excluded.estimate_minutes, "
                "updated_at = excluded.updated_at",
                (task_id, estimate_minutes),
            )
            row = conn.execute(
                "SELECT vikunja_task_id, estimate_minutes, updated_at "
                "FROM task_metadata WHERE vikunja_task_id = ?",
                (task_id,),
            ).fetchone()
            return dict(row)

    # ------------------------------------------------------------------
    # share_feeds (dynamic read-only consolidated .ics capability feeds)
    # ------------------------------------------------------------------
    @staticmethod
    def _row_to_share_feed(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": int(row["id"]),
            "token": row["token"],
            "name": row["name"],
            "color_hex": row["color_hex"],
            "default_privacy": row["default_privacy"],
            "calendars": json.loads(row["calendars_json"] or "[]"),
            "enabled": bool(row["enabled"]),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    def list_share_feeds(self) -> list[dict[str, Any]]:
        with self.connection() as conn:
            rows = conn.execute("SELECT * FROM share_feeds ORDER BY id ASC").fetchall()
            return [self._row_to_share_feed(r) for r in rows]

    def get_share_feed(self, feed_id: int) -> dict[str, Any] | None:
        with self.connection() as conn:
            row = conn.execute("SELECT * FROM share_feeds WHERE id = ?", (feed_id,)).fetchone()
            return self._row_to_share_feed(row) if row else None

    def get_share_feed_by_token(self, token: str) -> dict[str, Any] | None:
        with self.connection() as conn:
            row = conn.execute("SELECT * FROM share_feeds WHERE token = ?", (token,)).fetchone()
            return self._row_to_share_feed(row) if row else None

    def create_share_feed(
        self,
        *,
        token: str,
        name: str,
        color_hex: str | None,
        default_privacy: str,
        calendars: list[dict[str, str]],
        enabled: bool = True,
    ) -> dict[str, Any]:
        with self.connection() as conn:
            cur = conn.execute(
                "INSERT INTO share_feeds "
                "(token, name, color_hex, default_privacy, calendars_json, enabled) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (token, name, color_hex, default_privacy, json.dumps(calendars), int(enabled)),
            )
            row = conn.execute(
                "SELECT * FROM share_feeds WHERE id = ?", (cur.lastrowid,)
            ).fetchone()
            return self._row_to_share_feed(row)

    def update_share_feed(
        self,
        feed_id: int,
        *,
        name: str | None = None,
        color_hex: str | None = None,
        default_privacy: str | None = None,
        calendars: list[dict[str, str]] | None = None,
        enabled: bool | None = None,
        token: str | None = None,
    ) -> dict[str, Any] | None:
        with self.connection() as conn:
            existing = conn.execute("SELECT * FROM share_feeds WHERE id = ?", (feed_id,)).fetchone()
            if not existing:
                return None
            new_name = name if name is not None else existing["name"]
            new_color = color_hex if color_hex is not None else existing["color_hex"]
            new_privacy = (
                default_privacy if default_privacy is not None else existing["default_privacy"]
            )
            new_cals = (
                json.dumps(calendars) if calendars is not None else existing["calendars_json"]
            )
            new_enabled = int(enabled) if enabled is not None else existing["enabled"]
            new_token = token if token is not None else existing["token"]
            conn.execute(
                "UPDATE share_feeds SET token = ?, name = ?, color_hex = ?, "
                "default_privacy = ?, calendars_json = ?, enabled = ?, "
                "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
                (new_token, new_name, new_color, new_privacy, new_cals, new_enabled, feed_id),
            )
            row = conn.execute("SELECT * FROM share_feeds WHERE id = ?", (feed_id,)).fetchone()
            return self._row_to_share_feed(row)

    def delete_share_feed(self, feed_id: int) -> bool:
        with self.connection() as conn:
            cur = conn.execute("DELETE FROM share_feeds WHERE id = ?", (feed_id,))
            return cur.rowcount > 0

    # ------------------------------------------------------------------
    # external_calendars & external_calendar_events
    # ------------------------------------------------------------------
    @staticmethod
    def _row_to_external_calendar(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "radicale_calendar_id": row["radicale_calendar_id"],
            "name": row["name"],
            "url": row["url"],
            "color_hex": row["color_hex"],
            "refresh_minutes": row["refresh_minutes"],
            "enabled": bool(row["enabled"]),
            "etag": row["etag"],
            "last_modified": row["last_modified"],
            "last_synced_at": row["last_synced_at"],
            "last_error": row["last_error"],
            "events_count": row["events_count"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    def list_external_calendars(self) -> list[dict[str, Any]]:
        with self.connection() as conn:
            rows = conn.execute(
                "SELECT * FROM external_calendars ORDER BY created_at ASC, id ASC"
            ).fetchall()
            return [self._row_to_external_calendar(r) for r in rows]

    def list_external_calendar_ids(self) -> set[str]:
        with self.connection() as conn:
            rows = conn.execute("SELECT radicale_calendar_id FROM external_calendars").fetchall()
            return {r["radicale_calendar_id"] for r in rows}

    def get_external_calendar(self, sub_id: int) -> dict[str, Any] | None:
        with self.connection() as conn:
            row = conn.execute(
                "SELECT * FROM external_calendars WHERE id = ?", (sub_id,)
            ).fetchone()
            return self._row_to_external_calendar(row) if row else None

    def create_external_calendar(
        self,
        *,
        radicale_calendar_id: str,
        name: str,
        url: str,
        color_hex: str,
        refresh_minutes: int,
        enabled: bool = True,
    ) -> dict[str, Any]:
        with self.connection() as conn:
            cur = conn.execute(
                "INSERT INTO external_calendars "
                "(radicale_calendar_id, name, url, color_hex, refresh_minutes, enabled) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (radicale_calendar_id, name, url, color_hex, refresh_minutes, int(enabled)),
            )
            sub_id = cur.lastrowid
            row = conn.execute(
                "SELECT * FROM external_calendars WHERE id = ?", (sub_id,)
            ).fetchone()
            return self._row_to_external_calendar(row)

    def update_external_calendar(self, sub_id: int, **fields: Any) -> dict[str, Any] | None:
        allowed = {
            "name",
            "url",
            "color_hex",
            "refresh_minutes",
            "enabled",
            "etag",
            "last_modified",
            "last_synced_at",
            "last_error",
            "events_count",
        }
        updates: dict[str, Any] = {}
        for k, v in fields.items():
            if k not in allowed:
                continue
            updates[k] = int(v) if k == "enabled" else v
        if not updates:
            return self.get_external_calendar(sub_id)
        set_sql = ", ".join(f"{k} = ?" for k in updates)
        params = list(updates.values()) + [sub_id]
        with self.connection() as conn:
            cur = conn.execute(
                f"UPDATE external_calendars SET {set_sql}, "
                "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
                params,
            )
            if cur.rowcount == 0:
                return None
            row = conn.execute(
                "SELECT * FROM external_calendars WHERE id = ?", (sub_id,)
            ).fetchone()
            return self._row_to_external_calendar(row)

    def delete_external_calendar(self, sub_id: int) -> bool:
        with self.connection() as conn:
            cur = conn.execute("DELETE FROM external_calendars WHERE id = ?", (sub_id,))
            return cur.rowcount > 0

    def get_external_event_hashes(self, sub_id: int) -> dict[str, str]:
        with self.connection() as conn:
            rows = conn.execute(
                "SELECT uid, content_hash FROM external_calendar_events WHERE subscription_id = ?",
                (sub_id,),
            ).fetchall()
            return {r["uid"]: r["content_hash"] for r in rows}

    def replace_external_event_hashes(self, sub_id: int, hashes: dict[str, str]) -> None:
        with self.connection() as conn:
            conn.execute(
                "DELETE FROM external_calendar_events WHERE subscription_id = ?",
                (sub_id,),
            )
            if hashes:
                conn.executemany(
                    "INSERT INTO external_calendar_events (subscription_id, uid, content_hash) "
                    "VALUES (?, ?, ?)",
                    [(sub_id, uid, h) for uid, h in hashes.items()],
                )

    def prune_orphaned_events(self, valid_event_uids: set[str]) -> dict[str, int]:
        """Remove links and metadata referencing events no longer in Radicale."""
        with self.connection() as conn:
            link_rows = conn.execute(
                "SELECT id, radicale_event_uid FROM task_event_links"
            ).fetchall()
            orphan_link_ids = [
                r["id"] for r in link_rows if r["radicale_event_uid"] not in valid_event_uids
            ]
            if orphan_link_ids:
                conn.executemany(
                    "DELETE FROM task_event_links WHERE id = ?",
                    [(lid,) for lid in orphan_link_ids],
                )

            meta_rows = conn.execute("SELECT radicale_event_uid FROM event_metadata").fetchall()
            orphan_meta_uids = [
                r["radicale_event_uid"]
                for r in meta_rows
                if r["radicale_event_uid"] not in valid_event_uids
            ]
            if orphan_meta_uids:
                conn.executemany(
                    "DELETE FROM event_metadata WHERE radicale_event_uid = ?",
                    [(uid,) for uid in orphan_meta_uids],
                )

            return {
                "links_pruned": len(orphan_link_ids),
                "metadata_pruned": len(orphan_meta_uids),
            }

    def prune_orphaned_tasks(self, valid_task_ids: set[int]) -> int:
        """Remove links and task metadata referencing tasks no longer in Vikunja."""
        with self.connection() as conn:
            rows = conn.execute("SELECT id, vikunja_task_id FROM task_event_links").fetchall()
            orphan_ids = [r["id"] for r in rows if r["vikunja_task_id"] not in valid_task_ids]
            if orphan_ids:
                conn.executemany(
                    "DELETE FROM task_event_links WHERE id = ?",
                    [(lid,) for lid in orphan_ids],
                )
            meta_rows = conn.execute("SELECT vikunja_task_id FROM task_metadata").fetchall()
            orphan_meta = [
                (r["vikunja_task_id"],)
                for r in meta_rows
                if r["vikunja_task_id"] not in valid_task_ids
            ]
            if orphan_meta:
                conn.executemany(
                    "DELETE FROM task_metadata WHERE vikunja_task_id = ?",
                    orphan_meta,
                )
            return len(orphan_ids)

    # ------------------------------------------------------------------
    # caldav_cache
    # ------------------------------------------------------------------
    def get_cache_entry(self, calendar_url: str) -> dict[str, Any] | None:
        with self.connection() as conn:
            row = conn.execute(
                "SELECT calendar_url, ctag, display_name, color_hex, events_json, updated_at "
                "FROM caldav_cache WHERE calendar_url = ?",
                (calendar_url,),
            ).fetchone()
            return dict(row) if row else None

    def set_cache_entry(
        self,
        calendar_url: str,
        ctag: str,
        display_name: str | None,
        color_hex: str | None,
        events_map: dict[str, str],
    ) -> None:
        payload = json.dumps(events_map)
        with self.connection() as conn:
            conn.execute(
                "INSERT INTO caldav_cache "
                "(calendar_url, ctag, display_name, color_hex, events_json, updated_at) "
                "VALUES (?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) "
                "ON CONFLICT(calendar_url) DO UPDATE SET "
                "ctag = excluded.ctag, "
                "display_name = excluded.display_name, "
                "color_hex = excluded.color_hex, "
                "events_json = excluded.events_json, "
                "updated_at = excluded.updated_at",
                (calendar_url, ctag, display_name, color_hex, payload),
            )

    def delete_cache_entry(self, calendar_url: str) -> None:
        with self.connection() as conn:
            conn.execute("DELETE FROM caldav_cache WHERE calendar_url = ?", (calendar_url,))

    # ------------------------------------------------------------------
    # ui_settings
    # ------------------------------------------------------------------
    def get_all_settings(self) -> dict[str, Any]:
        with self.connection() as conn:
            rows = conn.execute("SELECT key, value_json FROM ui_settings").fetchall()
            return {r["key"]: json.loads(r["value_json"]) for r in rows}

    def set_settings(self, updates: dict[str, Any]) -> dict[str, Any]:
        with self.connection() as conn:
            for k, v in updates.items():
                conn.execute(
                    "INSERT INTO ui_settings (key, value_json, updated_at) "
                    "VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) "
                    "ON CONFLICT(key) DO UPDATE SET "
                    "value_json = excluded.value_json, "
                    "updated_at = excluded.updated_at",
                    (k, json.dumps(v)),
                )
        return self.get_all_settings()

    def delete_setting(self, key: str) -> None:
        with self.connection() as conn:
            conn.execute("DELETE FROM ui_settings WHERE key = ?", (key,))
