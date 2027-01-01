"""Radicale CalDAV client with SQLite CTag-aware caching and hit/miss stats."""

from __future__ import annotations

import asyncio
import json
import re
import threading
import time as time_mod
import uuid
import xml.etree.ElementTree as ET
from datetime import datetime
from typing import Any
from urllib.parse import quote, urljoin, urlparse
from xml.sax.saxutils import escape as xml_escape

import caldav
import httpx
from icalendar import Calendar

from cadence.db import OverlayDB
from cadence.recurrence import (
    build_ics_event,
    delete_ics_event,
    expand_calendar_events,
    parse_dt,
    update_ics_event,
)

DEFAULT_CALENDAR_COLORS = [
    "#5B8DEF",
    "#2EA89E",
    "#D99A3B",
    "#9A6FD6",
    "#D46A7E",
    "#56A36E",
    "#6E7B8B",
    "#DC7653",
]

NS = {
    "D": "DAV:",
    "C": "urn:ietf:params:xml:ns:caldav",
    "CS": "http://calendarserver.org/ns/",
    "I": "http://apple.com/ns/ical/",
}


def _slugify(name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", name.strip().lower()).strip("-")
    return slug or f"cal-{uuid.uuid4().hex[:8]}"


class CalDAVClient:
    """Async wrapper around Radicale using `caldav` + lightweight CTag checks."""

    def __init__(
        self,
        base_url: str,
        username: str,
        password: str,
        db: OverlayDB,
        default_tz: str = "America/Chicago",
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.username = username
        self.password = password
        self.db = db
        self.default_tz = default_tz
        self.cache_hits = 0
        self.cache_misses = 0
        self._lock = threading.Lock()
        self._http_client: httpx.Client | None = None
        self._async_client: httpx.AsyncClient | None = None
        self._dav_local = threading.local()
        self._dav_clients: list[caldav.DAVClient] = []
        self._calendars_cache: tuple[float, list[dict[str, Any]]] | None = None
        self._events_mem_cache: dict[str, tuple[str, dict[str, str]]] = {}
        self._summaries_mem_cache: dict[str, tuple[str, dict[str, dict[str, Any]]]] = {}

    def _get_http_client(self) -> httpx.Client:
        with self._lock:
            if self._http_client is None or self._http_client.is_closed:
                self._http_client = httpx.Client(
                    auth=(self.username, self.password),
                    timeout=15.0,
                    limits=httpx.Limits(max_connections=12, max_keepalive_connections=6),
                )
            return self._http_client

    def _get_async_client(self) -> httpx.AsyncClient:
        if self._async_client is None or self._async_client.is_closed:
            self._async_client = httpx.AsyncClient(
                timeout=5.0,
                limits=httpx.Limits(max_connections=4, max_keepalive_connections=2),
            )
        return self._async_client

    async def aclose(self) -> None:
        if self._async_client is not None and not self._async_client.is_closed:
            await self._async_client.aclose()
            self._async_client = None
        with self._lock:
            if self._http_client is not None and not self._http_client.is_closed:
                self._http_client.close()
                self._http_client = None
            if self._dav_clients:
                for dav in self._dav_clients:
                    try:
                        dav.close()
                    except Exception:
                        pass
                self._dav_clients.clear()
                self._dav_local = threading.local()

    def _invalidate_calendars_cache(self, cal_url: str | None = None) -> None:
        with self._lock:
            self._calendars_cache = None
            if cal_url is not None:
                self._events_mem_cache.pop(cal_url, None)
                self._summaries_mem_cache.pop(cal_url, None)
            else:
                self._events_mem_cache.clear()
                self._summaries_mem_cache.clear()

    def _dav_client(self) -> caldav.DAVClient:
        # caldav.DAVClient / niquests.Session is not thread-safe, so keep one per thread
        # and enable eager Basic auth (avoids anonymous 401 round-trip races on Radicale).
        client = getattr(self._dav_local, "client", None)
        if client is None:
            client = caldav.DAVClient(
                url=self.base_url,
                username=self.username,
                password=self.password,
                auth_type="basic",
                require_tls=False,
                timeout=15,
            )
            self._dav_local.client = client
            with self._lock:
                self._dav_clients.append(client)
        return client

    def _calendar_id_from_url(self, url: str) -> str:
        path = urlparse(url).path.strip("/")
        parts = path.split("/")
        return parts[-1] if parts else path

    def _calendar_url_for_id(self, calendar_id: str) -> str:
        if calendar_id.startswith("http://") or calendar_id.startswith("https://"):
            return calendar_id if calendar_id.endswith("/") else calendar_id + "/"
        return f"{self.base_url}/{self.username}/{calendar_id.strip('/')}/"

    async def ping(self) -> bool:
        try:
            resp = await self._get_async_client().get(self.base_url, follow_redirects=False)
            return resp.status_code in (200, 301, 302, 401)
        except Exception:
            return False

    def _list_calendars_sync(self, force_refresh: bool = False) -> list[dict[str, Any]]:
        if not force_refresh:
            with self._lock:
                if self._calendars_cache is not None:
                    ts, cached_cals = self._calendars_cache
                    if time_mod.monotonic() - ts < 1.5:
                        return list(cached_cals)

        principal_url = f"{self.base_url}/{self.username}/"
        body = (
            '<?xml version="1.0" encoding="utf-8" ?>'
            '<D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" '
            'xmlns:CS="http://calendarserver.org/ns/" xmlns:I="http://apple.com/ns/ical/">'
            "<D:prop>"
            "<D:resourcetype/>"
            "<D:displayname/>"
            "<I:calendar-color/>"
            "<CS:getctag/>"
            "</D:prop>"
            "</D:propfind>"
        )
        client = self._get_http_client()
        resp = client.request(
            "PROPFIND",
            principal_url,
            headers={"Depth": "1", "Content-Type": "application/xml; charset=utf-8"},
            content=body.encode("utf-8"),
        )
        resp.raise_for_status()
        root = ET.fromstring(resp.text)

        external_ids = self.db.list_external_calendar_ids()
        result: list[dict[str, Any]] = []
        idx = 0
        for response_el in root.findall("D:response", NS):
            href_el = response_el.find("D:href", NS)
            if href_el is None or not href_el.text:
                continue
            rt_el = response_el.find(".//D:resourcetype", NS)
            if rt_el is None or rt_el.find("C:calendar", NS) is None:
                continue
            href = href_el.text.strip()
            url = urljoin(f"{self.base_url}/", href)
            if not url.endswith("/"):
                url += "/"
            cal_id = self._calendar_id_from_url(url)

            name_el = response_el.find(".//D:displayname", NS)
            color_el = response_el.find(".//I:calendar-color", NS)
            ctag_el = response_el.find(".//CS:getctag", NS)

            name = name_el.text.strip() if name_el is not None and name_el.text else cal_id
            color = None
            if color_el is not None and color_el.text:
                raw_color = color_el.text.strip()
                color = raw_color[:7] if raw_color.startswith("#") else raw_color
            ctag = ctag_el.text.strip() if ctag_el is not None and ctag_el.text else ""
            is_ext = cal_id in external_ids

            result.append(
                {
                    "id": cal_id,
                    "url": url,
                    "name": name,
                    "color_hex": color
                    or DEFAULT_CALENDAR_COLORS[idx % len(DEFAULT_CALENDAR_COLORS)],
                    "read_only": is_ext,
                    "source": "subscription" if is_ext else "native",
                    "ctag": ctag,
                }
            )
            idx += 1

        with self._lock:
            self._calendars_cache = (time_mod.monotonic(), list(result))
        return result

    def _fetch_ctag_sync(self, calendar_url: str) -> str:
        body = (
            '<?xml version="1.0" encoding="utf-8" ?>'
            '<D:propfind xmlns:D="DAV:" xmlns:CS="http://calendarserver.org/ns/">'
            "<D:prop><CS:getctag/></D:prop>"
            "</D:propfind>"
        )
        resp = self._get_http_client().request(
            "PROPFIND",
            calendar_url,
            headers={"Depth": "0", "Content-Type": "application/xml; charset=utf-8"},
            content=body.encode("utf-8"),
        )
        resp.raise_for_status()
        root = ET.fromstring(resp.text)
        el = root.find(".//CS:getctag", NS)
        return el.text.strip() if el is not None and el.text else ""

    def _fetch_all_ics_sync(self, calendar_url: str) -> dict[str, str]:
        """Fetch all VCALENDAR objects in a calendar via caldav library. Returns {uid: raw_ics}."""
        client = self._dav_client()
        cal = client.calendar(url=calendar_url)
        events_map: dict[str, str] = {}
        for ev in cal.events():
            raw = ev.data
            if isinstance(raw, bytes):
                raw = raw.decode("utf-8")
            # RFC 5545 unfolds continuation lines beginning with space or tab
            unfolded = re.sub(r"\r?\n[ \t]", "", raw)
            uid = ""
            for line in unfolded.splitlines():
                if line.upper().startswith("UID:"):
                    uid = line.split(":", 1)[1].strip()
                    break
            if not uid:
                uid = urlparse(str(ev.url)).path.rsplit("/", 1)[-1].removesuffix(".ics")
            events_map[uid] = raw
        return events_map

    def _build_summaries(self, events_map: dict[str, str]) -> dict[str, dict[str, Any]]:
        summaries: dict[str, dict[str, Any]] = {}
        for uid, raw_ics in events_map.items():
            try:
                parsed = Calendar.from_ical(raw_ics)
                for comp in parsed.walk("VEVENT"):
                    if comp.get("RECURRENCE-ID") is None:
                        dt_s = comp.get("DTSTART")
                        dt_e = comp.get("DTEND")
                        summaries[uid] = {
                            "title": str(comp.get("SUMMARY", "")),
                            "start": dt_s.dt.isoformat() if dt_s else None,
                            "end": dt_e.dt.isoformat() if dt_e else None,
                        }
                        break
            except Exception:
                continue
        return summaries

    def get_cached_event_summaries(self) -> dict[str, dict[str, Any]]:
        """Return {uid: {title, start, end}} from memory or SQLite cache with zero network calls."""
        merged: dict[str, dict[str, Any]] = {}
        with self._lock:
            for _cal_url, (_ctag, summaries) in self._summaries_mem_cache.items():
                merged.update(summaries)
        if merged:
            return merged
        # Hydrate lazily from SQLite cache entries if process just started
        try:
            with self.db.connection() as conn:
                rows = conn.execute(
                    "SELECT calendar_url, ctag, events_json FROM caldav_cache"
                ).fetchall()
            for row in rows:
                try:
                    raw_map = json.loads(row["events_json"])
                except Exception:
                    continue
                summaries = self._build_summaries(raw_map)
                with self._lock:
                    self._summaries_mem_cache[row["calendar_url"]] = (row["ctag"] or "", summaries)
                merged.update(summaries)
        except Exception:
            pass
        return merged

    async def list_calendars(self, force_refresh: bool = False) -> list[dict[str, Any]]:
        return await asyncio.to_thread(self._list_calendars_sync, force_refresh)

    async def ensure_default_calendar(
        self, name: str = "Personal", color_hex: str = "#5B8DEF"
    ) -> dict[str, Any]:
        cals = await self.list_calendars()
        writable = [c for c in cals if not c.get("read_only")]
        if writable:
            return writable[0]
        return await self.create_calendar(name=name, color_hex=color_hex, slug="personal")

    def _create_calendar_sync(
        self, name: str, color_hex: str, slug: str | None = None
    ) -> dict[str, Any]:
        cal_id = _slugify(slug or name)
        cal_url = self._calendar_url_for_id(cal_id)
        safe_name = xml_escape(name)
        xml_body = (
            '<?xml version="1.0" encoding="utf-8" ?>'
            '<C:mkcalendar xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" '
            'xmlns:I="http://apple.com/ns/ical/">'
            "<D:set><D:prop>"
            f"<D:displayname>{safe_name}</D:displayname>"
            f"<I:calendar-color>{color_hex}</I:calendar-color>"
            "<C:supported-calendar-component-set>"
            '<C:comp name="VEVENT"/>'
            "</C:supported-calendar-component-set>"
            "</D:prop></D:set></C:mkcalendar>"
        )
        resp = self._get_http_client().request(
            "MKCALENDAR",
            cal_url,
            headers={"Content-Type": "application/xml; charset=utf-8"},
            content=xml_body.encode("utf-8"),
        )
        if resp.status_code not in (200, 201, 204):
            resp.raise_for_status()
        self._invalidate_calendars_cache()
        ctag = self._fetch_ctag_sync(cal_url)
        return {
            "id": cal_id,
            "url": cal_url,
            "name": name,
            "color_hex": color_hex,
            "read_only": False,
            "ctag": ctag,
        }

    async def create_calendar(
        self, name: str, color_hex: str = "#5B8DEF", slug: str | None = None
    ) -> dict[str, Any]:
        return await asyncio.to_thread(self._create_calendar_sync, name, color_hex, slug)

    def _update_calendar_sync(
        self, calendar_id: str, name: str | None, color_hex: str | None
    ) -> dict[str, Any]:
        cal_url = self._calendar_url_for_id(calendar_id)
        props = []
        if name is not None:
            props.append(f"<D:displayname>{xml_escape(name)}</D:displayname>")
        if color_hex is not None:
            props.append(f"<I:calendar-color>{color_hex}</I:calendar-color>")
        if props:
            xml_body = (
                '<?xml version="1.0" encoding="utf-8" ?>'
                '<D:propertyupdate xmlns:D="DAV:" xmlns:I="http://apple.com/ns/ical/">'
                f"<D:set><D:prop>{''.join(props)}</D:prop></D:set>"
                "</D:propertyupdate>"
            )
            resp = self._get_http_client().request(
                "PROPPATCH",
                cal_url,
                headers={"Content-Type": "application/xml; charset=utf-8"},
                content=xml_body.encode("utf-8"),
            )
            resp.raise_for_status()
        self._invalidate_calendars_cache()
        cals = self._list_calendars_sync(force_refresh=True)
        for c in cals:
            if c["id"] == calendar_id:
                return c
        raise ValueError(f"Calendar '{calendar_id}' not found")

    async def update_calendar(
        self, calendar_id: str, name: str | None = None, color_hex: str | None = None
    ) -> dict[str, Any]:
        return await asyncio.to_thread(self._update_calendar_sync, calendar_id, name, color_hex)

    def _delete_calendar_sync(self, calendar_id: str) -> bool:
        cal_url = self._calendar_url_for_id(calendar_id)
        resp = self._get_http_client().delete(cal_url)
        if resp.status_code == 404:
            return False
        if resp.status_code not in (200, 204):
            resp.raise_for_status()
        self.db.delete_cache_entry(cal_url)
        self._invalidate_calendars_cache(cal_url)
        return True

    async def delete_calendar(self, calendar_id: str) -> bool:
        return await asyncio.to_thread(self._delete_calendar_sync, calendar_id)

    def _get_cached_events_map_sync(self, cal_info: dict[str, Any]) -> dict[str, str]:
        cal_url = cal_info["url"]
        live_ctag = cal_info.get("ctag") or self._fetch_ctag_sync(cal_url)

        if live_ctag:
            with self._lock:
                mem = self._events_mem_cache.get(cal_url)
                if mem and mem[0] == live_ctag:
                    self.cache_hits += 1
                    return mem[1]

        cached = self.db.get_cache_entry(cal_url)
        if cached and live_ctag and cached["ctag"] == live_ctag:
            self.cache_hits += 1
            events_map = json.loads(cached["events_json"])
            with self._lock:
                self._events_mem_cache[cal_url] = (live_ctag, events_map)
                self._summaries_mem_cache[cal_url] = (live_ctag, self._build_summaries(events_map))
            return events_map

        self.cache_misses += 1
        events_map = self._fetch_all_ics_sync(cal_url)
        self.db.set_cache_entry(
            calendar_url=cal_url,
            ctag=live_ctag or "",
            display_name=cal_info.get("name"),
            color_hex=cal_info.get("color_hex"),
            events_map=events_map,
        )
        with self._lock:
            self._events_mem_cache[cal_url] = (live_ctag or "", events_map)
            self._summaries_mem_cache[cal_url] = (
                live_ctag or "",
                self._build_summaries(events_map),
            )
        return events_map

    async def get_all_cached_uids(self, force_refresh: bool = True) -> set[str]:
        """Return authoritative set of all event UIDs across all Radicale calendars."""
        cals = await self.list_calendars(force_refresh=force_refresh)
        uids: set[str] = set()
        for cal in cals:
            events_map = await asyncio.to_thread(self._get_cached_events_map_sync, cal)
            uids.update(events_map.keys())
        return uids

    async def list_events(
        self,
        range_start: datetime,
        range_end: datetime,
        calendar_ids: list[str] | None = None,
        target_tz: str | None = None,
        force_refresh: bool = False,
    ) -> list[dict[str, Any]]:
        tz = target_tz or self.default_tz
        cals = await self.list_calendars(force_refresh=force_refresh)
        if calendar_ids is not None:
            allowed = set(calendar_ids)
            cals = [c for c in cals if c["id"] in allowed]

        expanded_all: list[dict[str, Any]] = []
        for cal in cals:
            events_map = await asyncio.to_thread(self._get_cached_events_map_sync, cal)
            items = expand_calendar_events(list(events_map.values()), range_start, range_end, tz)
            for item in items:
                item["calendar_id"] = cal["id"]
                item["calendar_color"] = cal.get("color_hex")
            expanded_all.extend(items)
        expanded_all.sort(key=lambda x: x["start"])
        return expanded_all

    def _put_ics_sync(
        self, calendar_id: str, uid: str, ics_text: str, *, invalidate_cache: bool = True
    ) -> None:
        cal_url = self._calendar_url_for_id(calendar_id)
        safe_uid = quote(uid.replace("/", "_"), safe="")
        event_url = urljoin(cal_url, f"{safe_uid}.ics")
        resp = self._get_http_client().put(
            event_url,
            headers={"Content-Type": "text/calendar; charset=utf-8"},
            content=ics_text.encode("utf-8"),
        )
        resp.raise_for_status()
        if invalidate_cache:
            self.db.delete_cache_entry(cal_url)
            self._invalidate_calendars_cache(cal_url)

    def _delete_ics_sync(
        self, calendar_id: str, uid: str, *, invalidate_cache: bool = True
    ) -> None:
        cal_url = self._calendar_url_for_id(calendar_id)
        safe_uid = quote(uid.replace("/", "_"), safe="")
        event_url = urljoin(cal_url, f"{safe_uid}.ics")
        resp = self._get_http_client().delete(event_url)
        if resp.status_code not in (200, 204, 404):
            resp.raise_for_status()
        if invalidate_cache:
            self.db.delete_cache_entry(cal_url)
            self._invalidate_calendars_cache(cal_url)

    async def put_raw_ics(
        self, calendar_id: str, uid: str, ics_text: str, *, invalidate_cache: bool = True
    ) -> None:
        await asyncio.to_thread(
            self._put_ics_sync, calendar_id, uid, ics_text, invalidate_cache=invalidate_cache
        )

    async def delete_raw_ics(
        self, calendar_id: str, uid: str, *, invalidate_cache: bool = True
    ) -> None:
        await asyncio.to_thread(
            self._delete_ics_sync, calendar_id, uid, invalidate_cache=invalidate_cache
        )

    async def invalidate_calendar_cache(self, calendar_id: str) -> None:
        cal_url = self._calendar_url_for_id(calendar_id)
        self.db.delete_cache_entry(cal_url)
        self._invalidate_calendars_cache(cal_url)

    async def get_existing_uids(self, calendar_id: str) -> set[str]:
        cal_url = self._calendar_url_for_id(calendar_id)
        raw_map = await asyncio.to_thread(self._fetch_all_ics_sync, cal_url)
        return set(raw_map.keys())

    def is_subscription_calendar(self, calendar_id: str | None) -> bool:
        if not calendar_id:
            return False
        return calendar_id in self.db.list_external_calendar_ids()

    async def find_event_raw(self, uid: str, calendar_id: str | None = None) -> tuple[str, str]:
        """Locate (calendar_id, raw_ics) for an event UID."""
        cals = await self.list_calendars()
        if calendar_id:
            cals = [c for c in cals if c["id"] == calendar_id] + [
                c for c in cals if c["id"] != calendar_id
            ]
        for cal in cals:
            events_map = await asyncio.to_thread(self._get_cached_events_map_sync, cal)
            if uid in events_map:
                return cal["id"], events_map[uid]
        raise FileNotFoundError(f"Event UID '{uid}' not found in Radicale")

    async def create_event(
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
        uid: str | None = None,
        reminder_minutes: list[int] | None = None,
    ) -> dict[str, Any]:
        tz = timezone or self.default_tz
        if not calendar_id:
            cal = await self.ensure_default_calendar()
            calendar_id = cal["id"]
        start_val = parse_dt(start_datetime, tz, all_day=all_day)
        end_val = parse_dt(end_datetime, tz, all_day=all_day)
        event_uid, ics_text = build_ics_event(
            uid=uid,
            title=title,
            start=start_val,
            end=end_val,
            timezone=tz,
            description=description,
            location=location,
            rrule=rrule,
            color_hex=color_hex,
            reminder_minutes=reminder_minutes,
        )
        await asyncio.to_thread(self._put_ics_sync, calendar_id, event_uid, ics_text)
        return {
            "uid": event_uid,
            "calendar_id": calendar_id,
            "title": title,
            "start": start_val.isoformat(),
            "end": end_val.isoformat(),
            "all_day": all_day,
            "timezone": tz,
            "description": description,
            "location": location,
            "rrule": rrule,
            "is_recurring": bool(rrule),
            "color_hex": color_hex.upper() if color_hex else None,
            "reminder_minutes": sorted(set(reminder_minutes or [])),
        }

    async def update_event(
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
        reminder_minutes: list[int] | None = None,
    ) -> dict[str, Any]:
        found_cal_id, raw_ics = await self.find_event_raw(uid, calendar_id)
        if self.is_subscription_calendar(found_cal_id) or (
            target_calendar_id and self.is_subscription_calendar(target_calendar_id)
        ):
            raise PermissionError("Subscribed calendars are read-only")
        tz = timezone or self.default_tz
        occ_val = parse_dt(occurrence_start, tz) if occurrence_start else None
        start_val = parse_dt(start_datetime, tz, all_day=bool(all_day)) if start_datetime else None
        end_val = parse_dt(end_datetime, tz, all_day=bool(all_day)) if end_datetime else None

        updated_ics, new_uid, new_ics = update_ics_event(
            raw_ics,
            scope=scope,
            occurrence_start=occ_val,
            title=title,
            start=start_val,
            end=end_val,
            timezone=tz if timezone else None,
            description=description,
            location=location,
            rrule=rrule,
            color_hex=color_hex,
            reminder_minutes=reminder_minutes,
        )

        dest_cal_id = target_calendar_id or found_cal_id
        moving = bool(target_calendar_id and target_calendar_id != found_cal_id and scope == "all")

        result_uid = uid
        result_cal_id = dest_cal_id if moving else found_cal_id
        # Always write the new resource BEFORE deleting the old one to prevent data loss
        if new_uid and new_ics:
            await asyncio.to_thread(self._put_ics_sync, dest_cal_id, new_uid, new_ics)
            result_uid = new_uid
            result_cal_id = dest_cal_id

        if updated_ics == "":
            await asyncio.to_thread(self._delete_ics_sync, found_cal_id, uid)
        elif moving:
            await asyncio.to_thread(self._put_ics_sync, dest_cal_id, uid, updated_ics)
            await asyncio.to_thread(self._delete_ics_sync, found_cal_id, uid)
        else:
            await asyncio.to_thread(self._put_ics_sync, found_cal_id, uid, updated_ics)

        return {
            "uid": result_uid,
            "previous_uid": uid if result_uid != uid else None,
            "calendar_id": result_cal_id,
            "scope": scope,
        }

    async def delete_event(
        self,
        *,
        uid: str,
        calendar_id: str | None = None,
        scope: str = "all",
        occurrence_start: str | None = None,
        timezone: str | None = None,
    ) -> dict[str, Any]:
        found_cal_id, raw_ics = await self.find_event_raw(uid, calendar_id)
        if self.is_subscription_calendar(found_cal_id):
            raise PermissionError("Subscribed calendars are read-only")
        tz = timezone or self.default_tz
        occ_val = parse_dt(occurrence_start, tz) if occurrence_start else None
        updated_ics = delete_ics_event(raw_ics, scope=scope, occurrence_start=occ_val)
        if updated_ics is None:
            await asyncio.to_thread(self._delete_ics_sync, found_cal_id, uid)
            return {
                "uid": uid,
                "calendar_id": found_cal_id,
                "deleted_resource": True,
                "scope": scope,
            }
        await asyncio.to_thread(self._put_ics_sync, found_cal_id, uid, updated_ics)
        return {"uid": uid, "calendar_id": found_cal_id, "deleted_resource": False, "scope": scope}

    async def get_raw_ics(self, uid: str, calendar_id: str | None = None) -> str:
        _, raw_ics = await self.find_event_raw(uid, calendar_id)
        return raw_ics
