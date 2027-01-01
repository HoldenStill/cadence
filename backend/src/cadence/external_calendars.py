"""Server-side external .ics / webcal:// subscription sync & one-time .ics import.

Subscriptions are mirrored into dedicated Radicale collections (`ext-<slug>`) using
per-UID SHA-256 hash diffing so existing iOS Apple Calendar CalDAV accounts see them
automatically without per-device setup, while Cadence marks them `read_only=True`.
"""

from __future__ import annotations

import asyncio
import hashlib
import ipaddress
import os
import re
import socket
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urljoin, urlparse

import httpx
from icalendar import Calendar

from cadence.caldav_client import CalDAVClient, _slugify
from cadence.db import OverlayDB

MAX_ICS_BYTES = 10 * 1024 * 1024  # 10 MB hard cap
FETCH_TIMEOUT_SECONDS = 15.0


def normalize_feed_url(raw: str) -> str:
    """Normalize webcal:// / webcals:// to https:// and restrict schemes to http/https."""
    trimmed = raw.strip()
    if not trimmed:
        raise ValueError("Feed URL cannot be empty")
    lower = trimmed.lower()
    if lower.startswith("webcals://"):
        trimmed = "https://" + trimmed[len("webcals://") :]
    elif lower.startswith("webcal://"):
        trimmed = "https://" + trimmed[len("webcal://") :]
    parsed = urlparse(trimmed)
    if parsed.scheme not in ("http", "https"):
        raise ValueError(
            f"Unsupported URL scheme '{parsed.scheme}' (use https://, http://, or webcal://)"
        )
    if not parsed.netloc:
        raise ValueError("Feed URL must include a valid hostname")
    return trimmed


def sanitize_uid_for_storage(uid: str) -> str:
    """Return a filesystem/CalDAV-safe identifier derived from a VEVENT UID."""
    cleaned = re.sub(r"[^A-Za-z0-9._@-]+", "_", uid.strip()).strip("._")
    if not cleaned or len(cleaned) > 120 or ".." in cleaned:
        return "ext-" + hashlib.sha256(uid.encode("utf-8")).hexdigest()[:32]
    return cleaned


def _extract_tzids(component: Any) -> set[str]:
    tzids: set[str] = set()
    for prop_name in ("DTSTART", "DTEND", "DUE", "RECURRENCE-ID"):
        prop = component.get(prop_name)
        if prop is not None and hasattr(prop, "params"):
            tzid = prop.params.get("TZID")
            if tzid:
                tzids.add(str(tzid))
    return tzids


def parse_ics_vevents(raw_bytes: bytes) -> tuple[list[tuple[str, str]], list[str]]:
    """Parse raw .ics bytes into grouped `(uid, wrapped_vcalendar_text)` items.

    Master VEVENTs and RECURRENCE-ID overrides sharing the same UID are combined
    into a single VCALENDAR resource alongside any referenced VTIMEZONE blocks.
    """
    errors: list[str] = []
    if not raw_bytes or not raw_bytes.strip():
        return [], ["Empty .ics payload"]

    try:
        cal = Calendar.from_ical(raw_bytes)
    except Exception as exc:
        return [], [f"Invalid iCalendar data: {exc}"]

    tz_by_id: dict[str, Any] = {}
    for tz_comp in cal.walk("VTIMEZONE"):
        tzid = str(tz_comp.get("TZID", "")).strip()
        if tzid:
            tz_by_id[tzid] = tz_comp

    grouped: dict[str, list[Any]] = {}
    order: list[str] = []
    for comp in cal.walk("VEVENT"):
        if comp.get("DTSTART") is None:
            title = str(comp.get("SUMMARY", "untitled"))
            errors.append(f"Skipped event '{title}' missing DTSTART")
            continue
        raw_uid = str(comp.get("UID", "")).strip()
        if not raw_uid:
            # Deterministic fallback hash for UID-less events so repeated syncs remain stable
            dtstart_raw = comp.get("DTSTART").to_ical().decode("utf-8", "ignore")
            sig = f"{comp.get('SUMMARY', '')}|{dtstart_raw}"
            raw_uid = "gen-" + hashlib.sha256(sig.encode("utf-8")).hexdigest()[:24]
            comp.add("uid", raw_uid)
        if raw_uid not in grouped:
            grouped[raw_uid] = []
            order.append(raw_uid)
        grouped[raw_uid].append(comp)

    results: list[tuple[str, str]] = []
    for uid in order:
        comps = grouped[uid]
        wrapped = Calendar()
        wrapped.add("prodid", "-//Cadence//ExternalICS//EN")
        wrapped.add("version", "2.0")
        wrapped.add("calscale", "GREGORIAN")

        needed_tzids: set[str] = set()
        for comp in comps:
            needed_tzids.update(_extract_tzids(comp))
        for tzid in sorted(needed_tzids):
            if tzid in tz_by_id:
                wrapped.add_component(tz_by_id[tzid])

        for comp in comps:
            wrapped.add_component(comp)

        ics_text = wrapped.to_ical().decode("utf-8", errors="replace")
        results.append((uid, ics_text))

    return results, errors


def _rewrite_ics_uid(ics_text: str, new_uid: str) -> str:
    cal = Calendar.from_ical(ics_text)
    for comp in cal.walk("VEVENT"):
        comp.pop("UID", None)
        comp.add("uid", new_uid)
    return cal.to_ical().decode("utf-8", errors="replace")


def _content_hash(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _parse_iso_utc(raw: str | None) -> datetime | None:
    if not raw:
        return None
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        return dt.astimezone(UTC) if dt.tzinfo else dt.replace(tzinfo=UTC)
    except ValueError:
        return None


def _validate_feed_host(url: str) -> None:
    """Block SSRF against loopback, link-local, metadata, and private IPs unless opted in."""
    if os.environ.get("CADENCE_ALLOW_PRIVATE_ICS_URLS", "").lower() in ("1", "true", "yes"):
        return
    parsed = urlparse(url)
    host = parsed.hostname
    if not host:
        raise ValueError("Feed URL must include a valid hostname")
    if host.lower() in ("localhost", "radicale", "vikunja", "cadence-app"):
        raise ValueError(f"Blocked internal feed host '{host}'")
    try:
        infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80))
    except socket.gaierror as exc:
        raise ValueError(f"Could not resolve feed host '{host}': {exc}") from exc
    for info in infos:
        ip_str = info[4][0]
        try:
            ip = ipaddress.ip_address(ip_str)
        except ValueError:
            continue
        if (
            ip.is_loopback
            or ip.is_link_local
            or ip.is_multicast
            or ip.is_unspecified
            or ip.is_reserved
            or ip.is_private
        ):
            raise ValueError(f"Blocked non-public feed address '{ip_str}' for host '{host}'")


async def fetch_ics_url(
    url: str,
    *,
    etag: str | None = None,
    last_modified: str | None = None,
) -> tuple[int, bytes, str | None, str | None]:
    """Fetch an external .ics URL with SSRF checks, conditional headers, and a 10 MB cap."""
    headers = {"User-Agent": "Cadence/0.1 (ExternalICS)"}
    if etag:
        headers["If-None-Match"] = etag
    if last_modified:
        headers["If-Modified-Since"] = last_modified

    current_url = url
    async with httpx.AsyncClient(
        timeout=FETCH_TIMEOUT_SECONDS,
        follow_redirects=False,
    ) as client:
        for _ in range(6):
            _validate_feed_host(current_url)
            async with client.stream("GET", current_url, headers=headers) as resp:
                if resp.status_code in (301, 302, 303, 307, 308):
                    location = resp.headers.get("location")
                    if not location:
                        raise ValueError("Redirect response missing Location header")
                    current_url = normalize_feed_url(urljoin(current_url, location))
                    continue
                if resp.status_code == 304:
                    return (
                        304,
                        b"",
                        resp.headers.get("etag") or etag,
                        resp.headers.get("last-modified") or last_modified,
                    )
                resp.raise_for_status()
                chunks: list[bytes] = []
                total = 0
                async for chunk in resp.aiter_bytes():
                    total += len(chunk)
                    if total > MAX_ICS_BYTES:
                        raise ValueError(f"Feed exceeds {MAX_ICS_BYTES // (1024 * 1024)} MB limit")
                    chunks.append(chunk)
                return (
                    resp.status_code,
                    b"".join(chunks),
                    resp.headers.get("etag"),
                    resp.headers.get("last-modified"),
                )
        raise ValueError("Too many redirects while fetching external calendar feed")


async def import_ics_into_calendar(
    caldav: CalDAVClient,
    *,
    calendar_id: str,
    raw_bytes: bytes,
    mode: str = "upsert",
) -> dict[str, Any]:
    """Perform a one-time in-place .ics import into an existing writable Radicale calendar."""
    cals = await caldav.list_calendars()
    target = next((c for c in cals if c["id"] == calendar_id), None)
    if target is None:
        raise FileNotFoundError(f"Calendar '{calendar_id}' not found")
    if target.get("read_only"):
        raise PermissionError("Cannot import into a read-only subscribed calendar")

    items, errors = parse_ics_vevents(raw_bytes)
    existing_uids = await caldav.get_existing_uids(calendar_id) if mode == "upsert" else set()

    imported = 0
    updated = 0
    skipped = 0
    for uid, ics_text in items:
        try:
            if mode == "copy":
                target_uid = f"import-{uuid.uuid4().hex}"
                payload = _rewrite_ics_uid(ics_text, target_uid)
                await caldav.put_raw_ics(
                    calendar_id,
                    sanitize_uid_for_storage(target_uid),
                    payload,
                    invalidate_cache=False,
                )
                imported += 1
            else:
                safe_uid = sanitize_uid_for_storage(uid)
                existed = uid in existing_uids or safe_uid in existing_uids
                await caldav.put_raw_ics(calendar_id, safe_uid, ics_text, invalidate_cache=False)
                if existed:
                    updated += 1
                else:
                    imported += 1
        except Exception as exc:
            skipped += 1
            errors.append(f"Failed to import '{uid}': {exc}")

    if imported or updated:
        await caldav.invalidate_calendar_cache(calendar_id)

    return {
        "calendar_id": calendar_id,
        "mode": mode,
        "imported": imported,
        "updated": updated,
        "skipped": skipped,
        "errors": errors,
    }


class ExternalCalendarService:
    """Manages external .ics subscriptions mirrored into Radicale `ext-<slug>` calendars."""

    def __init__(self, db: OverlayDB, caldav: CalDAVClient) -> None:
        self.db = db
        self.caldav = caldav
        self._sync_locks: dict[int, asyncio.Lock] = {}

    def _lock_for(self, sub_id: int) -> asyncio.Lock:
        lock = self._sync_locks.get(sub_id)
        if lock is None:
            lock = asyncio.Lock()
            self._sync_locks[sub_id] = lock
        return lock

    async def _unique_radicale_id(self, name: str) -> str:
        base = f"ext-{_slugify(name)}"[:48].rstrip("-") or "ext-calendar"
        existing_cals = await self.caldav.list_calendars(force_refresh=True)
        taken = {c["id"] for c in existing_cals} | self.db.list_external_calendar_ids()
        candidate = base
        counter = 2
        while candidate in taken:
            candidate = f"{base}-{counter}"
            counter += 1
        return candidate

    async def create_subscription(
        self,
        *,
        name: str,
        url: str,
        color_hex: str = "#5B8DEF",
        refresh_minutes: int = 60,
        enabled: bool = True,
    ) -> dict[str, Any]:
        normalized = normalize_feed_url(url)
        radicale_id = await self._unique_radicale_id(name)
        await self.caldav.create_calendar(
            name=name,
            color_hex=color_hex,
            slug=radicale_id,
        )
        try:
            sub = self.db.create_external_calendar(
                radicale_calendar_id=radicale_id,
                name=name,
                url=normalized,
                color_hex=color_hex.upper(),
                refresh_minutes=refresh_minutes,
                enabled=enabled,
            )
        except Exception:
            try:
                await self.caldav.delete_calendar(radicale_id)
            except Exception:
                pass
            raise
        if enabled:
            result = await self.sync_subscription(sub["id"], force=True)
            return result
        return {
            "subscription": sub,
            "status": "not_modified",
            "added": 0,
            "updated": 0,
            "removed": 0,
            "error": None,
        }

    async def update_subscription(
        self,
        sub_id: int,
        *,
        name: str | None = None,
        url: str | None = None,
        color_hex: str | None = None,
        refresh_minutes: int | None = None,
        enabled: bool | None = None,
    ) -> dict[str, Any]:
        existing = self.db.get_external_calendar(sub_id)
        if not existing:
            raise FileNotFoundError(f"Subscription {sub_id} not found")

        updates: dict[str, Any] = {}
        if name is not None:
            updates["name"] = name
        if url is not None:
            updates["url"] = normalize_feed_url(url)
            updates["etag"] = None
            updates["last_modified"] = None
        if color_hex is not None:
            updates["color_hex"] = color_hex.upper()
        if refresh_minutes is not None:
            updates["refresh_minutes"] = refresh_minutes
        if enabled is not None:
            updates["enabled"] = enabled

        if name is not None or color_hex is not None:
            try:
                await self.caldav.update_calendar(
                    existing["radicale_calendar_id"],
                    name=name,
                    color_hex=color_hex,
                )
            except Exception:
                pass

        updated = self.db.update_external_calendar(sub_id, **updates)
        assert updated is not None
        return updated

    async def delete_subscription(self, sub_id: int) -> bool:
        existing = self.db.get_external_calendar(sub_id)
        if not existing:
            return False
        rad_id = existing["radicale_calendar_id"]
        # Remove mirrored Radicale collection & invalidate caches first
        try:
            await self.caldav.delete_calendar(rad_id)
        except Exception:
            pass
        self.db.delete_external_calendar(sub_id)
        self._sync_locks.pop(sub_id, None)
        return True

    async def sync_subscription(self, sub_id: int, *, force: bool = False) -> dict[str, Any]:
        async with self._lock_for(sub_id):
            sub = self.db.get_external_calendar(sub_id)
            if not sub:
                raise FileNotFoundError(f"Subscription {sub_id} not found")

            rad_id = sub["radicale_calendar_id"]
            now_iso = datetime.now(UTC).isoformat().replace("+00:00", "Z")
            try:
                status_code, raw_bytes, new_etag, new_last_mod = await fetch_ics_url(
                    sub["url"],
                    etag=None if force else sub.get("etag"),
                    last_modified=None if force else sub.get("last_modified"),
                )
            except Exception as exc:
                err_msg = str(exc)[:400]
                updated = self.db.update_external_calendar(
                    sub_id,
                    last_error=err_msg,
                    last_synced_at=now_iso,
                )
                return {
                    "subscription": updated,
                    "status": "error",
                    "added": 0,
                    "updated": 0,
                    "removed": 0,
                    "error": err_msg,
                }

            if status_code == 304:
                updated = self.db.update_external_calendar(
                    sub_id,
                    last_synced_at=now_iso,
                    last_error=None,
                    etag=new_etag,
                    last_modified=new_last_mod,
                )
                return {
                    "subscription": updated,
                    "status": "not_modified",
                    "added": 0,
                    "updated": 0,
                    "removed": 0,
                    "error": None,
                }

            items, parse_errors = parse_ics_vevents(raw_bytes)
            if not items and parse_errors and parse_errors[0].startswith("Invalid iCalendar"):
                err_msg = parse_errors[0][:400]
                updated = self.db.update_external_calendar(
                    sub_id,
                    last_error=err_msg,
                    last_synced_at=now_iso,
                )
                return {
                    "subscription": updated,
                    "status": "error",
                    "added": 0,
                    "updated": 0,
                    "removed": 0,
                    "error": err_msg,
                }

            prev_hashes = self.db.get_external_event_hashes(sub_id)
            next_hashes: dict[str, str] = {}
            added = 0
            changed = 0
            removed = 0

            try:
                for uid, ics_text in items:
                    safe_uid = sanitize_uid_for_storage(uid)
                    digest = _content_hash(ics_text)
                    next_hashes[safe_uid] = digest
                    old_digest = prev_hashes.get(safe_uid)
                    if old_digest == digest:
                        continue
                    await self.caldav.put_raw_ics(
                        rad_id, safe_uid, ics_text, invalidate_cache=False
                    )
                    if old_digest is None:
                        added += 1
                    else:
                        changed += 1

                for stale_uid in set(prev_hashes.keys()) - set(next_hashes.keys()):
                    await self.caldav.delete_raw_ics(rad_id, stale_uid, invalidate_cache=False)
                    removed += 1
            except Exception as exc:
                if added or changed or removed:
                    await self.caldav.invalidate_calendar_cache(rad_id)
                err_msg = str(exc)[:400]
                updated = self.db.update_external_calendar(
                    sub_id,
                    last_error=err_msg,
                    last_synced_at=now_iso,
                )
                return {
                    "subscription": updated,
                    "status": "error",
                    "added": added,
                    "updated": changed,
                    "removed": removed,
                    "error": err_msg,
                }

            if added or changed or removed:
                await self.caldav.invalidate_calendar_cache(rad_id)

            self.db.replace_external_event_hashes(sub_id, next_hashes)
            warn_msg = "; ".join(parse_errors[:3]) if parse_errors else None
            updated = self.db.update_external_calendar(
                sub_id,
                etag=new_etag,
                last_modified=new_last_mod,
                last_synced_at=now_iso,
                last_error=warn_msg,
                events_count=len(next_hashes),
            )
            return {
                "subscription": updated,
                "status": "synced",
                "added": added,
                "updated": changed,
                "removed": removed,
                "error": warn_msg,
            }

    async def sync_due_subscriptions(self) -> list[dict[str, Any]]:
        """Sync any enabled subscription whose refresh interval has elapsed."""
        now = datetime.now(UTC)
        results: list[dict[str, Any]] = []
        for sub in self.db.list_external_calendars():
            if not sub["enabled"]:
                continue
            last_dt = _parse_iso_utc(sub.get("last_synced_at"))
            interval = timedelta(minutes=max(5, int(sub["refresh_minutes"])))
            if last_dt is None or now - last_dt >= interval:
                try:
                    results.append(await self.sync_subscription(sub["id"]))
                except Exception:
                    continue
        return results
