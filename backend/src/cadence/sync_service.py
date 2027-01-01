"""Unified orchestration layer merging Radicale events, Vikunja tasks, and SQLite overlay."""

from __future__ import annotations

import asyncio
import time as time_mod
from datetime import date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import httpx

from cadence.caldav_client import CalDAVClient
from cadence.db import OverlayDB
from cadence.recurrence import expand_calendar_events, parse_dt
from cadence.vikunja_client import VikunjaClient


def _compute_completion_state(linked_tasks: list[dict[str, Any]]) -> tuple[str, int, int]:
    total = len(linked_tasks)
    if total == 0:
        return "none", 0, 0
    done_count = sum(1 for t in linked_tasks if t["done"])
    if done_count == 0:
        return "open", 0, total
    if done_count == total:
        return "all_done", done_count, total
    return "partial", done_count, total


class SyncService:
    def __init__(
        self,
        db: OverlayDB,
        caldav: CalDAVClient,
        vikunja: VikunjaClient,
        default_tz: str = "America/Chicago",
    ) -> None:
        self.db = db
        self.caldav = caldav
        self.vikunja = vikunja
        self.default_tz = default_tz
        self._last_cleanup_ts = 0.0

    async def get_effective_timezone(self) -> str:
        settings = self.db.get_all_settings()
        return settings.get("timezone") or self.default_tz

    async def cleanup_orphans(self, force_refresh: bool = True) -> dict[str, int]:
        """Lazy orphan cleanup: prune links/metadata whose upstream UID or task ID is gone."""
        result = {"links_pruned": 0, "metadata_pruned": 0, "task_links_pruned": 0}
        try:
            valid_uids = await self.caldav.get_all_cached_uids(force_refresh=force_refresh)
            event_stats = self.db.prune_orphaned_events(valid_uids)
            result["links_pruned"] = event_stats["links_pruned"]
            result["metadata_pruned"] = event_stats["metadata_pruned"]
        except Exception:
            pass
        try:
            tasks = await self.vikunja.list_tasks(include_done=True)
            valid_ids = {t["id"] for t in tasks}
            result["task_links_pruned"] = self.db.prune_orphaned_tasks(valid_ids)
        except Exception:
            pass
        self._last_cleanup_ts = time_mod.monotonic()
        return result

    async def force_sync(self) -> dict[str, Any]:
        """Explicit full sync: refresh calendar CTags, prune orphans, return timing stats."""
        started = time_mod.monotonic()
        cals = await self.caldav.list_calendars(force_refresh=True)
        all_uids: set[str] = set()
        for cal in cals:
            events_map = await asyncio.to_thread(self.caldav._get_cached_events_map_sync, cal)
            all_uids.update(events_map.keys())
        event_stats = self.db.prune_orphaned_events(all_uids)
        task_links_pruned = 0
        try:
            tasks = await self.vikunja.list_tasks(include_done=True)
            task_links_pruned = self.db.prune_orphaned_tasks({t["id"] for t in tasks})
        except Exception:
            pass
        self._last_cleanup_ts = time_mod.monotonic()
        return {
            "calendars_refreshed": len(cals),
            "links_pruned": event_stats["links_pruned"],
            "metadata_pruned": event_stats["metadata_pruned"],
            "task_links_pruned": task_links_pruned,
            "duration_ms": int((time_mod.monotonic() - started) * 1000),
        }

    async def list_enriched_events(
        self,
        start_str: str,
        end_str: str,
        calendar_ids: list[str] | None = None,
        run_orphan_cleanup: bool = True,
    ) -> list[dict[str, Any]]:
        tz_name = await self.get_effective_timezone()
        tz = ZoneInfo(tz_name)
        range_start = parse_dt(start_str, tz_name)
        range_end = parse_dt(end_str, tz_name)
        if not isinstance(range_start, datetime):
            range_start = datetime.combine(range_start, time.min, tzinfo=tz)
        if not isinstance(range_end, datetime):
            range_end = datetime.combine(range_end, time.max, tzinfo=tz)

        # Throttle background orphan cleanup so rapid prev/next calendar navigation stays fast
        should_prune = (
            run_orphan_cleanup
            and calendar_ids is None
            and (time_mod.monotonic() - self._last_cleanup_ts > 300)
        )

        # Single PROPFIND Depth: 1 discovers all calendars + CTags (reusing 1.5s cache when fresh)
        all_cals = await self.caldav.list_calendars(force_refresh=should_prune)
        allowed = set(calendar_ids) if calendar_ids is not None else None
        target_cals = (
            [c for c in all_cals if c["id"] in allowed] if allowed is not None else all_cals
        )

        # Fetch cached/updated raw ICS maps in parallel across calendars
        cal_to_scan = all_cals if should_prune else target_cals
        maps_list = await asyncio.gather(
            *(
                asyncio.to_thread(self.caldav._get_cached_events_map_sync, cal)
                for cal in cal_to_scan
            )
        )
        all_uids: set[str] = set()
        events: list[dict[str, Any]] = []
        for cal, events_map in zip(cal_to_scan, maps_list, strict=True):
            all_uids.update(events_map.keys())
            if allowed is None or cal["id"] in allowed:
                items = expand_calendar_events(
                    list(events_map.values()), range_start, range_end, tz_name
                )
                for item in items:
                    item["calendar_id"] = cal["id"]
                    item["calendar_color"] = cal.get("color_hex")
                events.extend(items)
        events.sort(key=lambda x: x["start"])

        all_meta = self.db.get_all_event_metadata()
        all_links = self.db.list_links()
        returned_uids = {ev["uid"] for ev in events}
        need_tasks = should_prune or any(
            lk["radicale_event_uid"] in returned_uids for lk in all_links
        )
        tasks_by_id: dict[int, dict[str, Any]] = {}
        tasks_loaded = False
        if need_tasks:
            try:
                all_tasks = await self.vikunja.list_tasks(include_done=True)
                tasks_by_id = {t["id"]: t for t in all_tasks}
                tasks_loaded = True
            except Exception:
                pass

        # Prune orphans against the already-fetched sets (zero extra network calls!)
        if should_prune and all_cals:
            self.db.prune_orphaned_events(all_uids)
            if tasks_loaded:
                self.db.prune_orphaned_tasks(set(tasks_by_id.keys()))
            self._last_cleanup_ts = time_mod.monotonic()
            # Re-read overlay tables only if we actually pruned
            all_meta = self.db.get_all_event_metadata()
            all_links = self.db.list_links()

        links_by_uid: dict[str, list[dict[str, Any]]] = {}
        for link in all_links:
            task = tasks_by_id.get(link["vikunja_task_id"])
            if not task:
                continue
            links_by_uid.setdefault(link["radicale_event_uid"], []).append(
                {
                    "link_id": link["id"],
                    "task_id": task["id"],
                    "title": task["title"],
                    "done": task["done"],
                    "project_id": task["project_id"],
                    "link_type": link["link_type"],
                }
            )

        enriched: list[dict[str, Any]] = []
        for ev in events:
            meta = all_meta.get(ev["uid"], {})
            color_hex = meta.get("color_hex") or ev.get("ics_color") or ev.get("calendar_color")
            linked = links_by_uid.get(ev["uid"], [])
            comp_state, done_count, total_count = _compute_completion_state(linked)
            enriched.append(
                {
                    "uid": ev["uid"],
                    "calendar_id": ev["calendar_id"],
                    "title": ev["title"],
                    "start": ev["start"],
                    "end": ev["end"],
                    "all_day": ev["all_day"],
                    "timezone": ev.get("timezone") or tz_name,
                    "description": ev.get("description"),
                    "location": ev.get("location"),
                    "rrule": ev.get("rrule"),
                    "is_recurring": ev.get("is_recurring", False),
                    "occurrence_start": ev.get("occurrence_start"),
                    "is_exception": ev.get("is_exception", False),
                    "color_hex": color_hex,
                    "icon": meta.get("icon"),
                    "notes_md": meta.get("notes_md"),
                    "reminder_minutes": ev.get("reminder_minutes", []),
                    "linked_tasks": linked,
                    "completion_state": comp_state,
                    "linked_done_count": done_count,
                    "linked_total_count": total_count,
                }
            )
        return enriched

    async def list_enriched_tasks(
        self,
        *,
        project_id: int | None = None,
        filter_str: str | None = None,
        include_done: bool = False,
    ) -> list[dict[str, Any]]:
        tasks = await self.vikunja.list_tasks(
            project_id=project_id,
            filter_str=filter_str,
            include_done=include_done,
        )
        all_links = self.db.list_links()
        links_by_task: dict[int, list[dict[str, Any]]] = {}
        for link in all_links:
            links_by_task.setdefault(link["vikunja_task_id"], []).append(link)

        # Zero-network lookup from in-memory / SQLite event summary cache
        event_summary_cache = self.caldav.get_cached_event_summaries() if all_links else {}

        result: list[dict[str, Any]] = []
        task_meta_map = self.db.get_all_task_metadata()
        # Build parent lookup from subtask relations so every child knows its parent
        parent_by_child: dict[int, tuple[int, str]] = {}
        for t in tasks:
            for st in t.get("subtasks") or []:
                parent_by_child[int(st["id"])] = (int(t["id"]), t["title"])
        for t in tasks:
            linked_events = []
            for link in links_by_task.get(t["id"], []):
                ev_meta = event_summary_cache.get(link["radicale_event_uid"], {})
                linked_events.append(
                    {
                        "link_id": link["id"],
                        "event_uid": link["radicale_event_uid"],
                        "calendar_id": link["calendar_id"],
                        "title": ev_meta.get("title"),
                        "start": ev_meta.get("start"),
                        "end": ev_meta.get("end"),
                        "link_type": link["link_type"],
                    }
                )
            t_meta = task_meta_map.get(t["id"], {})
            parent_info = parent_by_child.get(int(t["id"]))
            result.append(
                {
                    **t,
                    "estimate_minutes": t_meta.get("estimate_minutes"),
                    "parent_task_id": parent_info[0] if parent_info else None,
                    "parent_task_title": parent_info[1] if parent_info else None,
                    "linked_events": linked_events,
                }
            )
        return result

    async def create_event_with_metadata(
        self,
        *,
        title: str,
        start_datetime: str,
        end_datetime: str,
        calendar_id: str | None = None,
        all_day: bool = False,
        rrule: str | None = None,
        timezone: str | None = None,
        color_hex: str | None = None,
        description: str | None = None,
        location: str | None = None,
        icon: str | None = None,
        notes_md: str | None = None,
        reminder_minutes: list[int] | None = None,
    ) -> dict[str, Any]:
        tz = timezone or await self.get_effective_timezone()
        created = await self.caldav.create_event(
            title=title,
            start_datetime=start_datetime,
            end_datetime=end_datetime,
            calendar_id=calendar_id,
            all_day=all_day,
            rrule=rrule,
            timezone=tz,
            color_hex=color_hex,
            description=description,
            location=location,
            reminder_minutes=reminder_minutes,
        )
        if color_hex or icon or notes_md:
            self.db.upsert_event_metadata(
                created["uid"],
                color_hex=color_hex.upper() if color_hex else None,
                icon=icon,
                notes_md=notes_md,
            )
        meta = self.db.get_event_metadata(created["uid"]) or {}
        return {
            **created,
            "color_hex": meta.get("color_hex") or created.get("color_hex"),
            "icon": meta.get("icon"),
            "notes_md": meta.get("notes_md"),
            "linked_tasks": [],
            "completion_state": "none",
            "linked_done_count": 0,
            "linked_total_count": 0,
        }

    async def delete_calendar_with_cleanup(self, calendar_id: str) -> dict[str, Any]:
        deleted = await self.caldav.delete_calendar(calendar_id)
        if not deleted:
            return {"calendar_id": calendar_id, "deleted": False}
        links_removed = self.db.delete_links_for_calendar(calendar_id)
        shares_updated = self.db.remove_calendar_from_share_feeds(calendar_id)
        settings = self.db.get_all_settings()
        hidden = settings.get("hidden_calendars", [])
        if calendar_id in hidden:
            self.db.set_settings(
                {"hidden_calendars": [cid for cid in hidden if cid != calendar_id]}
            )
        await self.cleanup_orphans()
        return {
            "calendar_id": calendar_id,
            "deleted": True,
            "links_removed": links_removed,
            "share_feeds_updated": shares_updated,
        }

    async def update_event_with_metadata(
        self,
        *,
        uid: str,
        calendar_id: str | None = None,
        target_calendar_id: str | None = None,
        scope: str = "all",
        occurrence_start: str | None = None,
        title: str | None = None,
        start_datetime: str | None = None,
        end_datetime: str | None = None,
        all_day: bool | None = None,
        rrule: str | None = None,
        timezone: str | None = None,
        color_hex: str | None = None,
        description: str | None = None,
        location: str | None = None,
        icon: str | None = None,
        notes_md: str | None = None,
        reminder_minutes: list[int] | None = None,
    ) -> dict[str, Any]:
        res = await self.caldav.update_event(
            uid=uid,
            calendar_id=calendar_id,
            target_calendar_id=target_calendar_id,
            scope=scope,
            occurrence_start=occurrence_start,
            title=title,
            start_datetime=start_datetime,
            end_datetime=end_datetime,
            all_day=all_day,
            rrule=rrule,
            timezone=timezone,
            color_hex=color_hex,
            description=description,
            location=location,
            reminder_minutes=reminder_minutes,
        )
        target_uid = res["uid"]
        if target_calendar_id and res.get("calendar_id") == target_calendar_id:
            self.db.update_links_calendar(target_uid, target_calendar_id)
        if target_uid != uid:
            prev_meta = self.db.get_event_metadata(uid) or {}
            self.db.upsert_event_metadata(
                target_uid,
                color_hex=(
                    color_hex.upper()
                    if color_hex is not None
                    else prev_meta.get("color_hex")
                ),
                icon=icon if icon is not None else prev_meta.get("icon"),
                notes_md=notes_md if notes_md is not None else prev_meta.get("notes_md"),
            )
        elif any(x is not None for x in (color_hex, icon, notes_md)):
            self.db.upsert_event_metadata(
                target_uid,
                color_hex=color_hex.upper() if color_hex else None,
                icon=icon,
                notes_md=notes_md,
            )
        return res

    async def delete_event_with_links(
        self,
        *,
        uid: str,
        calendar_id: str | None = None,
        scope: str = "all",
        occurrence_start: str | None = None,
        delete_linked_tasks: bool = False,
    ) -> dict[str, Any]:
        tz_name = await self.get_effective_timezone()
        links_snapshot = (
            self.db.list_links(event_uid=uid) if (delete_linked_tasks and scope == "all") else []
        )

        # Delete the CalDAV event FIRST so a CalDAV failure never silently destroys linked tasks
        res = await self.caldav.delete_event(
            uid=uid,
            calendar_id=calendar_id,
            scope=scope,
            occurrence_start=occurrence_start,
            timezone=tz_name,
        )
        linked_tasks_deleted = 0
        if res.get("deleted_resource"):
            if delete_linked_tasks and scope == "all":
                for link in links_snapshot:
                    if await self.vikunja.delete_task(link["vikunja_task_id"]):
                        linked_tasks_deleted += 1
            self.db.delete_links_for_event(uid)
            self.db.delete_event_metadata(uid)
        return {**res, "linked_tasks_deleted": linked_tasks_deleted}

    async def delete_task_with_links(
        self,
        task_id: int,
        *,
        delete_linked_events: bool = False,
    ) -> dict[str, Any]:
        links = self.db.list_links(task_id=task_id)
        # Delete the Vikunja task FIRST so a Vikunja failure never silently destroys linked events
        deleted = await self.vikunja.delete_task(task_id)
        events_deleted = 0
        if deleted and delete_linked_events:
            for link in links:
                try:
                    await self.caldav.delete_event(
                        uid=link["radicale_event_uid"],
                        calendar_id=link["calendar_id"],
                        scope="all",
                    )
                    self.db.delete_links_for_event(link["radicale_event_uid"])
                    self.db.delete_event_metadata(link["radicale_event_uid"])
                    events_deleted += 1
                except FileNotFoundError:
                    pass
        if deleted:
            self.db.delete_links_for_task(task_id)
        return {"task_id": task_id, "deleted": deleted, "linked_events_deleted": events_deleted}

    async def toggle_event_completion(self, uid: str, done: bool) -> dict[str, Any]:
        """Toggle all linked tasks for an event to `done` (symmetric completion)."""
        links = self.db.list_links(event_uid=uid)
        updated_tasks = []
        for link in links:
            try:
                task = await self.vikunja.update_task(link["vikunja_task_id"], done=done)
                updated_tasks.append(task)
            except httpx.HTTPStatusError as exc:
                if exc.response.status_code == 404:
                    self.db.delete_link(link["id"])
                    continue
                raise
        return {
            "event_uid": uid,
            "done": done,
            "updated_task_count": len(updated_tasks),
            "tasks": updated_tasks,
        }

    async def schedule_task(
        self,
        *,
        task_id: int,
        start_datetime: str,
        duration_minutes: int = 60,
        calendar_id: str | None = None,
        color_hex: str | None = None,
    ) -> dict[str, Any]:
        """Atomically create a CalDAV time-block event and link it to the Vikunja task."""
        task = await self.vikunja.get_task(task_id)
        if not task:
            raise FileNotFoundError(f"Vikunja task {task_id} not found")

        tz_name = await self.get_effective_timezone()
        start_dt = parse_dt(start_datetime, tz_name)
        if not isinstance(start_dt, datetime):
            start_dt = datetime.combine(start_dt, time(9, 0), tzinfo=ZoneInfo(tz_name))
        end_dt = start_dt + timedelta(minutes=duration_minutes)

        event = await self.create_event_with_metadata(
            title=task["title"],
            start_datetime=start_dt.isoformat(),
            end_datetime=end_dt.isoformat(),
            calendar_id=calendar_id,
            timezone=tz_name,
            color_hex=color_hex or task.get("hex_color"),
            description=task.get("description"),
        )
        try:
            link = self.db.create_link(
                vikunja_task_id=task_id,
                radicale_event_uid=event["uid"],
                calendar_id=event["calendar_id"],
                link_type="time_block",
            )
        except Exception:
            await self.caldav.delete_event(uid=event["uid"], calendar_id=event["calendar_id"])
            self.db.delete_event_metadata(event["uid"])
            raise

        linked_summary = [
            {
                "link_id": link["id"],
                "task_id": task["id"],
                "title": task["title"],
                "done": task["done"],
                "project_id": task["project_id"],
                "link_type": "time_block",
            }
        ]
        comp_state, done_count, total_count = _compute_completion_state(linked_summary)
        event["linked_tasks"] = linked_summary
        event["completion_state"] = comp_state
        event["linked_done_count"] = done_count
        event["linked_total_count"] = total_count
        return {"event": event, "task": task, "link": link}

    async def find_free_slots(
        self,
        *,
        target_date: str,
        duration_minutes: int = 30,
        working_hours_start: str = "09:00",
        working_hours_end: str = "17:00",
        calendar_ids: list[str] | None = None,
    ) -> list[dict[str, Any]]:
        tz_name = await self.get_effective_timezone()
        tz = ZoneInfo(tz_name)
        d = date.fromisoformat(target_date[:10])
        sh, sm = (int(x) for x in working_hours_start.split(":", 1))
        eh, em = (int(x) for x in working_hours_end.split(":", 1))
        window_start = datetime.combine(d, time(sh, sm), tzinfo=tz)
        window_end = datetime.combine(d, time(eh, em), tzinfo=tz)

        events = await self.caldav.list_events(
            range_start=window_start,
            range_end=window_end,
            calendar_ids=calendar_ids,
            target_tz=tz_name,
        )
        busy: list[tuple[datetime, datetime]] = []
        for ev in events:
            if ev["all_day"]:
                continue
            s = parse_dt(ev["start"], tz_name)
            e = parse_dt(ev["end"], tz_name)
            if isinstance(s, datetime) and isinstance(e, datetime):
                s_clipped = max(s.astimezone(tz), window_start)
                e_clipped = min(e.astimezone(tz), window_end)
                if e_clipped > s_clipped:
                    busy.append((s_clipped, e_clipped))
        busy.sort(key=lambda pair: pair[0])

        merged: list[tuple[datetime, datetime]] = []
        for s, e in busy:
            if not merged or s > merged[-1][1]:
                merged.append((s, e))
            else:
                merged[-1] = (merged[-1][0], max(merged[-1][1], e))

        slots: list[dict[str, Any]] = []
        cursor = window_start
        for s, e in merged:
            if (s - cursor).total_seconds() >= duration_minutes * 60:
                slots.append(
                    {
                        "start": cursor.isoformat(),
                        "end": s.isoformat(),
                        "duration_minutes": int((s - cursor).total_seconds() // 60),
                    }
                )
            cursor = max(cursor, e)
        if (window_end - cursor).total_seconds() >= duration_minutes * 60:
            slots.append(
                {
                    "start": cursor.isoformat(),
                    "end": window_end.isoformat(),
                    "duration_minutes": int((window_end - cursor).total_seconds() // 60),
                }
            )
        return slots
