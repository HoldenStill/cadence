"""Unified orchestration layer merging Radicale events, Vikunja tasks, and SQLite overlay."""

from __future__ import annotations

from datetime import date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from cadence.caldav_client import CalDAVClient
from cadence.db import OverlayDB
from cadence.recurrence import parse_dt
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

    async def get_effective_timezone(self) -> str:
        settings = self.db.get_all_settings()
        return settings.get("timezone") or self.default_tz

    async def cleanup_orphans(self) -> dict[str, int]:
        """Lazy orphan cleanup: prune links/metadata whose upstream UID or task ID is gone."""
        result = {"links_pruned": 0, "metadata_pruned": 0, "task_links_pruned": 0}
        try:
            valid_uids = await self.caldav.get_all_cached_uids()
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
        return result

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

        if run_orphan_cleanup:
            await self.cleanup_orphans()

        events = await self.caldav.list_events(
            range_start=range_start,
            range_end=range_end,
            calendar_ids=calendar_ids,
            target_tz=tz_name,
        )
        all_meta = self.db.get_all_event_metadata()
        all_links = self.db.list_links()
        tasks_by_id: dict[int, dict[str, Any]] = {}
        if all_links:
            try:
                all_tasks = await self.vikunja.list_tasks(include_done=True)
                tasks_by_id = {t["id"]: t for t in all_tasks}
            except Exception:
                pass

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

        # Look up cached event titles/starts cheaply without extra network calls if possible
        event_summary_cache: dict[str, dict[str, Any]] = {}
        cals = await self.caldav.list_calendars()
        for cal in cals:
            cached = self.db.get_cache_entry(cal["url"])
            if not cached:
                continue
            import json

            from icalendar import Calendar

            try:
                raw_map = json.loads(cached["events_json"])
            except Exception:
                continue
            for uid, raw_ics in raw_map.items():
                try:
                    parsed = Calendar.from_ical(raw_ics)
                    for comp in parsed.walk("VEVENT"):
                        if comp.get("RECURRENCE-ID") is None:
                            dt_s = comp.get("DTSTART")
                            dt_e = comp.get("DTEND")
                            event_summary_cache[uid] = {
                                "title": str(comp.get("SUMMARY", "")),
                                "start": dt_s.dt.isoformat() if dt_s else None,
                                "end": dt_e.dt.isoformat() if dt_e else None,
                            }
                            break
                except Exception:
                    continue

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
        )
        target_uid = res["uid"]
        if target_calendar_id and res.get("calendar_id") == target_calendar_id:
            self.db.update_links_calendar(target_uid, target_calendar_id)
        if any(x is not None for x in (color_hex, icon, notes_md)):
            self.db.upsert_event_metadata(
                target_uid,
                color_hex=color_hex.upper() if color_hex else None,
                icon=icon,
                notes_md=notes_md,
            )
        elif target_uid != uid:
            prev_meta = self.db.get_event_metadata(uid)
            if prev_meta:
                self.db.upsert_event_metadata(
                    target_uid,
                    color_hex=prev_meta.get("color_hex"),
                    icon=prev_meta.get("icon"),
                    notes_md=prev_meta.get("notes_md"),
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
        linked_tasks_deleted = 0
        if delete_linked_tasks and scope == "all":
            links = self.db.list_links(event_uid=uid)
            for link in links:
                if await self.vikunja.delete_task(link["vikunja_task_id"]):
                    linked_tasks_deleted += 1

        res = await self.caldav.delete_event(
            uid=uid,
            calendar_id=calendar_id,
            scope=scope,
            occurrence_start=occurrence_start,
        )
        if res.get("deleted_resource"):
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
        events_deleted = 0
        if delete_linked_events:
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
        deleted = await self.vikunja.delete_task(task_id)
        self.db.delete_links_for_task(task_id)
        return {"task_id": task_id, "deleted": deleted, "linked_events_deleted": events_deleted}

    async def toggle_event_completion(self, uid: str, done: bool) -> dict[str, Any]:
        """Toggle all linked tasks for an event to `done` (symmetric completion)."""
        links = self.db.list_links(event_uid=uid)
        updated_tasks = []
        for link in links:
            task = await self.vikunja.update_task(link["vikunja_task_id"], done=done)
            updated_tasks.append(task)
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
