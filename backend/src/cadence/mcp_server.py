"""Stateless Streamable HTTP FastMCP server exposing 42 typed planning & management tools."""

from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Any, Literal
from zoneinfo import ZoneInfo

from fastmcp import FastMCP

from cadence.caldav_client import CalDAVClient
from cadence.db import OverlayDB
from cadence.external_calendars import (
    MAX_ICS_BYTES,
    ExternalCalendarService,
    import_ics_into_calendar,
)
from cadence.routers.tasks import validate_reparent
from cadence.sync_service import SyncService
from cadence.vikunja_client import VikunjaClient


def _task_local_date(due_date: str | None, tz_name: str) -> str | None:
    if not due_date:
        return None
    raw = due_date.strip()
    if len(raw) == 10 and raw[4] == "-" and raw[7] == "-":
        return raw
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        tz = ZoneInfo(tz_name)
        return (dt.astimezone(tz) if dt.tzinfo else dt.replace(tzinfo=tz)).date().isoformat()
    except ValueError:
        return raw[:10]


def _guard_writable_calendar(caldav: CalDAVClient, *calendar_ids: str | None) -> None:
    for cid in calendar_ids:
        if cid and caldav.is_subscription_calendar(cid):
            raise PermissionError(f"Calendar '{cid}' is a read-only subscription")


def build_mcp_server(
    sync: SyncService,
    caldav: CalDAVClient,
    vikunja: VikunjaClient,
    db: OverlayDB,
    external_calendars: ExternalCalendarService | None = None,
) -> FastMCP:
    """Create the Cadence FastMCP instance with 42 typed tools."""
    mcp = FastMCP(name="Cadence")

    # ------------------------------------------------------------------
    # Overview, Search & Daily Briefing
    # ------------------------------------------------------------------
    @mcp.tool()
    async def get_schedule_overview(
        start_date: str,
        end_date: str,
        calendar_ids: list[str] | None = None,
        include_done_tasks: bool = False,
    ) -> dict[str, Any]:
        """Return events, tasks, links, and projects for a date range (ISO date or datetime)."""
        events = await sync.list_enriched_events(
            start_str=start_date,
            end_str=end_date,
            calendar_ids=calendar_ids,
            run_orphan_cleanup=True,
        )
        tasks = await sync.list_enriched_tasks(include_done=include_done_tasks)
        projects = await vikunja.list_projects()
        return {
            "start_date": start_date,
            "end_date": end_date,
            "events": events,
            "tasks": tasks,
            "projects": projects,
        }

    @mcp.tool()
    async def search(
        query: str,
        include_done: bool = False,
        start_date: str | None = None,
        end_date: str | None = None,
    ) -> dict[str, Any]:
        """Search tasks, events, projects, and labels by keyword (events default to -30d/+90d)."""
        q = query.strip().lower()
        tz_name = await sync.get_effective_timezone()
        tz = ZoneInfo(tz_name)
        now = datetime.now(tz)
        eff_start = start_date or (now - timedelta(days=30)).date().isoformat()
        eff_end = end_date or (now + timedelta(days=90)).date().isoformat()

        tasks = await sync.list_enriched_tasks(include_done=include_done)
        events = await sync.list_enriched_events(
            start_str=eff_start,
            end_str=eff_end,
            run_orphan_cleanup=False,
        )
        projects = await vikunja.list_projects()
        labels = await vikunja.list_labels()

        def _hit(*values: Any) -> bool:
            return not q or any(q in str(v).lower() for v in values if v is not None)

        matched_tasks = [
            t
            for t in tasks
            if _hit(t.get("title"), t.get("description"), " ".join(t.get("labels") or []))
        ]
        matched_events = [
            e
            for e in events
            if _hit(e.get("title"), e.get("description"), e.get("location"), e.get("notes_md"))
        ]
        matched_projects = [
            p for p in projects if _hit(p.get("title"), p.get("description"))
        ]
        matched_labels = [lbl for lbl in labels if _hit(lbl.get("title"))]

        return {
            "query": query,
            "event_range": {"start_date": eff_start, "end_date": eff_end},
            "tasks": matched_tasks,
            "events": matched_events,
            "projects": matched_projects,
            "labels": matched_labels,
        }

    @mcp.tool()
    async def daily_briefing(date_str: str | None = None) -> dict[str, Any]:
        """Return a compact briefing for a date: events, due/overdue tasks, and free slots."""
        tz_name = await sync.get_effective_timezone()
        tz = ZoneInfo(tz_name)
        target_day = date.fromisoformat(date_str[:10]) if date_str else datetime.now(tz).date()
        day_iso = target_day.isoformat()
        stored = db.get_all_settings()
        work_start = stored.get("working_hours_start", "09:00")
        work_end = stored.get("working_hours_end", "17:00")
        hidden = set(stored.get("hidden_calendars") or [])

        start_bound = f"{day_iso}T00:00:00"
        end_bound = f"{day_iso}T23:59:59"
        all_events = await sync.list_enriched_events(
            start_str=start_bound,
            end_str=end_bound,
            run_orphan_cleanup=False,
        )
        events = [e for e in all_events if e.get("calendar_id") not in hidden]
        visible_cal_ids = [
            c["id"] for c in await caldav.list_calendars() if c["id"] not in hidden
        ]
        free_slots = await sync.find_free_slots(
            target_date=day_iso,
            duration_minutes=30,
            working_hours_start=work_start,
            working_hours_end=work_end,
            calendar_ids=visible_cal_ids or None,
        )
        tasks = await sync.list_enriched_tasks(include_done=False)
        due_today = [t for t in tasks if _task_local_date(t.get("due_date"), tz_name) == day_iso]
        overdue = [
            t
            for t in tasks
            if (d := _task_local_date(t.get("due_date"), tz_name)) is not None and d < day_iso
        ]
        return {
            "date": day_iso,
            "timezone": tz_name,
            "working_hours": {"start": work_start, "end": work_end},
            "events": events,
            "due_today_tasks": due_today,
            "overdue_tasks": overdue,
            "free_slots": free_slots,
        }

    # ------------------------------------------------------------------
    # Calendars
    # ------------------------------------------------------------------
    @mcp.tool()
    async def list_calendars() -> list[dict[str, Any]]:
        """List all Radicale calendars with id, name, color_hex, read_only flag, and ctag."""
        return await caldav.list_calendars()

    @mcp.tool()
    async def create_calendar(
        name: str,
        color_hex: str = "#5B8DEF",
        slug: str | None = None,
    ) -> dict[str, Any]:
        """Create a new color-coded Radicale calendar."""
        return await caldav.create_calendar(name=name, color_hex=color_hex, slug=slug)

    @mcp.tool()
    async def update_calendar(
        calendar_id: str,
        name: str | None = None,
        color_hex: str | None = None,
    ) -> dict[str, Any]:
        """Rename a Radicale calendar or change its color_hex."""
        _guard_writable_calendar(caldav, calendar_id)
        return await caldav.update_calendar(
            calendar_id=calendar_id,
            name=name,
            color_hex=color_hex,
        )

    @mcp.tool()
    async def delete_calendar(calendar_id: str) -> dict[str, Any]:
        """Delete a Radicale calendar and clean up overlay links and share-feed entries."""
        _guard_writable_calendar(caldav, calendar_id)
        return await sync.delete_calendar_with_cleanup(calendar_id)

    # ------------------------------------------------------------------
    # Events
    # ------------------------------------------------------------------
    @mcp.tool()
    async def list_events(
        start_date: str,
        end_date: str,
        calendar_ids: list[str] | None = None,
    ) -> list[dict[str, Any]]:
        """List events within a date/datetime range without fetching tasks or projects."""
        return await sync.list_enriched_events(
            start_str=start_date,
            end_str=end_date,
            calendar_ids=calendar_ids,
            run_orphan_cleanup=False,
        )

    @mcp.tool()
    async def create_event(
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
        """Create a CalDAV event with RRULE, timezone, color, icon, notes, and VALARM reminders."""
        _guard_writable_calendar(caldav, calendar_id)
        return await sync.create_event_with_metadata(
            title=title,
            start_datetime=start_datetime,
            end_datetime=end_datetime,
            calendar_id=calendar_id,
            all_day=all_day,
            rrule=rrule,
            timezone=timezone,
            color_hex=color_hex,
            description=description,
            location=location,
            icon=icon,
            notes_md=notes_md,
            reminder_minutes=reminder_minutes,
        )

    @mcp.tool()
    async def update_event(
        event_uid: str,
        calendar_id: str | None = None,
        target_calendar_id: str | None = None,
        scope: Literal["all", "single", "following"] = "all",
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
        """Update event details, color/icon/notes, reminders, recurrence, or move calendars."""
        _guard_writable_calendar(caldav, calendar_id, target_calendar_id)
        return await sync.update_event_with_metadata(
            uid=event_uid,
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
            icon=icon,
            notes_md=notes_md,
            reminder_minutes=reminder_minutes,
        )

    @mcp.tool()
    async def complete_event(event_uid: str, done: bool = True) -> dict[str, Any]:
        """Toggle completion on all Vikunja tasks linked to an event."""
        return await sync.toggle_event_completion(uid=event_uid, done=done)

    @mcp.tool()
    async def delete_event(
        event_uid: str,
        calendar_id: str | None = None,
        scope: Literal["all", "single", "following"] = "all",
        occurrence_start: str | None = None,
        delete_linked_tasks: bool = False,
    ) -> dict[str, Any]:
        """Delete an event or occurrence; optionally delete linked tasks (default false)."""
        _guard_writable_calendar(caldav, calendar_id)
        return await sync.delete_event_with_links(
            uid=event_uid,
            calendar_id=calendar_id,
            scope=scope,
            occurrence_start=occurrence_start,
            delete_linked_tasks=delete_linked_tasks,
        )

    @mcp.tool()
    async def import_ics(
        calendar_id: str,
        ics_text: str,
        mode: Literal["upsert", "copy"] = "upsert",
    ) -> dict[str, Any]:
        """Import raw RFC 5545 .ics calendar text into a writable Radicale calendar."""
        _guard_writable_calendar(caldav, calendar_id)
        raw_bytes = ics_text.encode("utf-8")
        if len(raw_bytes) > MAX_ICS_BYTES:
            raise ValueError(
                f".ics payload exceeds {MAX_ICS_BYTES // (1024 * 1024)} MB limit"
            )
        return await import_ics_into_calendar(
            caldav,
            calendar_id=calendar_id,
            raw_bytes=raw_bytes,
            mode=mode,
        )

    @mcp.tool()
    async def find_free_slots(
        date: str,
        duration_minutes: int = 30,
        working_hours_start: str = "09:00",
        working_hours_end: str = "17:00",
        calendar_ids: list[str] | None = None,
    ) -> list[dict[str, Any]]:
        """Find available free time slots on a date (YYYY-MM-DD) within working hours (HH:MM)."""
        return await sync.find_free_slots(
            target_date=date,
            duration_minutes=duration_minutes,
            working_hours_start=working_hours_start,
            working_hours_end=working_hours_end,
            calendar_ids=calendar_ids,
        )

    # ------------------------------------------------------------------
    # Projects & Kanban Buckets
    # ------------------------------------------------------------------
    @mcp.tool()
    async def list_projects(include_archived: bool = False) -> list[dict[str, Any]]:
        """List Vikunja projects with id, title, hex_color, and kanban_view_id."""
        return await vikunja.list_projects(include_archived=include_archived)

    @mcp.tool()
    async def create_project(
        title: str,
        hex_color: str | None = None,
        description: str | None = None,
    ) -> dict[str, Any]:
        """Create a new Vikunja project."""
        return await vikunja.create_project(
            title=title,
            hex_color=hex_color,
            description=description,
        )

    @mcp.tool()
    async def update_project(
        project_id: int,
        title: str | None = None,
        hex_color: str | None = None,
        description: str | None = None,
        is_archived: bool | None = None,
    ) -> dict[str, Any]:
        """Update a Vikunja project's title, color, description, or archive state."""
        updates: dict[str, Any] = {}
        if title is not None:
            updates["title"] = title
        if hex_color is not None:
            updates["hex_color"] = hex_color
        if description is not None:
            updates["description"] = description
        if is_archived is not None:
            updates["is_archived"] = is_archived
        return await vikunja.update_project(project_id, **updates)

    @mcp.tool()
    async def delete_project(project_id: int) -> dict[str, Any]:
        """Delete a Vikunja project by ID."""
        deleted = await vikunja.delete_project(project_id)
        return {"deleted": deleted, "project_id": project_id}

    @mcp.tool()
    async def list_kanban_buckets(project_id: int) -> dict[str, Any]:
        """Return a project's Kanban buckets and the mapping of bucket_id -> task IDs."""
        buckets = await vikunja.list_project_buckets(project_id)
        kanban_map = await vikunja.get_kanban_bucket_map(project_id)
        return {
            "project_id": project_id,
            "buckets": buckets,
            "kanban_map": kanban_map,
        }

    @mcp.tool()
    async def create_project_bucket(project_id: int, title: str) -> dict[str, Any]:
        """Create a new Kanban column (bucket) in a Vikunja project."""
        return await vikunja.create_project_bucket(project_id, title)

    # ------------------------------------------------------------------
    # Labels
    # ------------------------------------------------------------------
    @mcp.tool()
    async def list_labels() -> list[dict[str, Any]]:
        """List all Vikunja labels with id, title, and hex_color."""
        return await vikunja.list_labels()

    @mcp.tool()
    async def create_label(title: str, hex_color: str = "#5B8DEF") -> dict[str, Any]:
        """Create a new Vikunja label with title and hex_color."""
        return await vikunja.create_label(title=title, hex_color=hex_color)

    @mcp.tool()
    async def update_label(
        label_id: int,
        title: str | None = None,
        hex_color: str | None = None,
    ) -> dict[str, Any]:
        """Rename a Vikunja label or update its hex_color."""
        updates: dict[str, Any] = {}
        if title is not None:
            updates["title"] = title
        if hex_color is not None:
            updates["hex_color"] = hex_color
        return await vikunja.update_label(label_id, **updates)

    @mcp.tool()
    async def delete_label(label_id: int) -> dict[str, Any]:
        """Delete a Vikunja label by ID."""
        deleted = await vikunja.delete_label(label_id)
        return {"deleted": deleted, "label_id": label_id}

    @mcp.tool()
    async def manage_task_label(
        task_id: int,
        label_name: str,
        action: Literal["attach", "detach"] = "attach",
        hex_color: str = "#5B8DEF",
    ) -> dict[str, Any]:
        """Attach or detach a label on a Vikunja task (creates the label if missing on attach)."""
        existing = await vikunja.list_labels()
        match = next((lbl for lbl in existing if lbl["title"].lower() == label_name.lower()), None)
        if action == "attach":
            if match is None:
                match = await vikunja.create_label(title=label_name, hex_color=hex_color)
            await vikunja.attach_label(task_id, match["id"])
            return {"action": "attached", "task_id": task_id, "label": match}
        if match is None:
            return {"action": "not_found", "task_id": task_id, "label_name": label_name}
        await vikunja.detach_label(task_id, match["id"])
        return {"action": "detached", "task_id": task_id, "label": match}

    # ------------------------------------------------------------------
    # Tasks & Subtasks
    # ------------------------------------------------------------------
    @mcp.tool()
    async def list_tasks(
        project_id: int | None = None,
        filter: str | None = None,
        include_done: bool = False,
    ) -> dict[str, Any]:
        """List Vikunja tasks (with linked events) and available project metadata."""
        tasks = await sync.list_enriched_tasks(
            project_id=project_id,
            filter_str=filter,
            include_done=include_done,
        )
        projects = await vikunja.list_projects()
        return {"tasks": tasks, "projects": projects}

    @mcp.tool()
    async def get_task(task_id: int) -> dict[str, Any]:
        """Fetch a single enriched task by ID (including subtasks, parent, and linked events)."""
        tasks = await sync.list_enriched_tasks(include_done=True)
        for t in tasks:
            if int(t["id"]) == task_id:
                return t
        raise FileNotFoundError(f"Task {task_id} not found")

    @mcp.tool()
    async def create_task(
        title: str,
        project_id: int | None = None,
        description: str | None = None,
        due_date: str | None = None,
        hex_color: str | None = None,
        priority: int | None = None,
        is_favorite: bool | None = None,
        repeat_after: int | None = None,
        repeat_mode: int | None = None,
        estimate_minutes: int | None = None,
        labels: list[str] | None = None,
        label_ids: list[int] | None = None,
        reminders: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        """Create a Vikunja task with color, priority, favorite, repeat, labels, and reminders."""
        created = await vikunja.create_task(
            title=title,
            project_id=project_id,
            description=description,
            due_date=due_date,
            hex_color=hex_color,
            priority=priority,
            is_favorite=is_favorite,
            repeat_after=repeat_after,
            repeat_mode=repeat_mode,
            labels=labels,
            label_ids=label_ids,
            reminders=reminders,
        )
        if estimate_minutes is not None:
            db.upsert_task_metadata(created["id"], estimate_minutes=estimate_minutes)
            created["estimate_minutes"] = estimate_minutes
        return created

    @mcp.tool()
    async def update_task(
        task_id: int,
        title: str | None = None,
        description: str | None = None,
        due_date: str | None = None,
        hex_color: str | None = None,
        priority: int | None = None,
        done: bool | None = None,
        project_id: int | None = None,
        is_favorite: bool | None = None,
        repeat_after: int | None = None,
        repeat_mode: int | None = None,
        bucket_id: int | None = None,
        estimate_minutes: int | None = None,
        reminders: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        """Update fields on an existing task (color, bucket_id, estimate, reminders, etc.)."""
        has_task_fields = any(
            x is not None
            for x in (
                title,
                description,
                due_date,
                hex_color,
                priority,
                done,
                project_id,
                is_favorite,
                repeat_after,
                repeat_mode,
                reminders,
            )
        )
        if has_task_fields:
            updated = await vikunja.update_task(
                task_id,
                title=title,
                description=description,
                due_date=due_date,
                hex_color=hex_color,
                priority=priority,
                done=done,
                project_id=project_id,
                is_favorite=is_favorite,
                repeat_after=repeat_after,
                repeat_mode=repeat_mode,
                reminders=reminders,
            )
        else:
            fetched = await vikunja.get_task(task_id)
            if not fetched:
                raise FileNotFoundError(f"Task {task_id} not found")
            updated = fetched

        if estimate_minutes is not None:
            db.upsert_task_metadata(task_id, estimate_minutes=estimate_minutes or None)

        if bucket_id is not None:
            view = await vikunja.get_kanban_view(updated["project_id"])
            if view:
                await vikunja.move_task_to_bucket(
                    updated["project_id"],
                    int(view["id"]),
                    bucket_id,
                    task_id,
                )

        enriched = await sync.list_enriched_tasks(include_done=True)
        for t in enriched:
            if int(t["id"]) == task_id:
                return t
        if estimate_minutes is not None:
            updated["estimate_minutes"] = estimate_minutes or None
        return updated

    @mcp.tool()
    async def create_subtask(parent_task_id: int, title: str) -> dict[str, Any]:
        """Add a native Vikunja subtask under an existing parent task."""
        return await vikunja.create_subtask(parent_task_id=parent_task_id, title=title)

    @mcp.tool()
    async def set_task_parent(
        task_id: int,
        parent_task_id: int | None = None,
    ) -> dict[str, Any]:
        """Nest or reparent a task under parent_task_id, or pass null to make it top-level."""
        tasks = await sync.list_enriched_tasks(include_done=True)
        by_id = {int(t["id"]): t for t in tasks}
        validate_reparent(by_id, task_id, parent_task_id)

        old_parent_raw = by_id[task_id].get("parent_task_id")
        old_parent_id = int(old_parent_raw) if old_parent_raw is not None else None
        if old_parent_id != parent_task_id:
            if old_parent_id is not None:
                await vikunja.detach_subtask(old_parent_id, task_id)
            if parent_task_id is not None:
                try:
                    await vikunja.attach_subtask(parent_task_id, task_id)
                except Exception:
                    if old_parent_id is not None:
                        await vikunja.attach_subtask(old_parent_id, task_id)
                    raise

        enriched = await sync.list_enriched_tasks(include_done=True)
        for t in enriched:
            if int(t["id"]) == task_id:
                return t
        raise FileNotFoundError(f"Task {task_id} not found")

    @mcp.tool()
    async def reschedule_overdue_tasks(
        target_date: str,
        task_ids: list[int] | None = None,
    ) -> dict[str, Any]:
        """Batch-reschedule overdue open tasks (or a subset by task_ids) to target_date."""
        tz_name = await sync.get_effective_timezone()
        today_iso = datetime.now(ZoneInfo(tz_name)).date().isoformat()
        target_clean = date.fromisoformat(target_date[:10]).isoformat()
        id_filter = set(task_ids) if task_ids is not None else None

        tasks = await sync.list_enriched_tasks(include_done=False)
        candidates = [
            t
            for t in tasks
            if (d := _task_local_date(t.get("due_date"), tz_name)) is not None
            and d < today_iso
            and (id_filter is None or int(t["id"]) in id_filter)
        ]
        updated = []
        for t in candidates:
            res = await vikunja.update_task(int(t["id"]), due_date=target_clean)
            updated.append({"id": res["id"], "title": res["title"], "due_date": res["due_date"]})
        return {
            "target_date": target_clean,
            "rescheduled_count": len(updated),
            "tasks": updated,
        }

    @mcp.tool()
    async def delete_task(
        task_id: int,
        delete_linked_events: bool = False,
    ) -> dict[str, Any]:
        """Delete a Vikunja task; optionally delete its linked calendar events (default false)."""
        return await sync.delete_task_with_links(
            task_id=task_id,
            delete_linked_events=delete_linked_events,
        )

    @mcp.tool()
    async def complete_task(task_id: int, done: bool = True) -> dict[str, Any]:
        """Mark a Vikunja task complete (done=True) or reopen it (done=False)."""
        return await vikunja.update_task(task_id, done=done)

    # ------------------------------------------------------------------
    # Links & Scheduling
    # ------------------------------------------------------------------
    @mcp.tool()
    async def list_links(
        task_id: int | None = None,
        event_uid: str | None = None,
    ) -> list[dict[str, Any]]:
        """List task-event links (optionally filtered by task_id or event_uid)."""
        return db.list_links(task_id=task_id, event_uid=event_uid)

    @mcp.tool()
    async def schedule_task(
        task_id: int,
        start_datetime: str,
        duration_minutes: int = 60,
        calendar_id: str | None = None,
        color_hex: str | None = None,
    ) -> dict[str, Any]:
        """Atomically create a CalDAV time-block event and link it to a Vikunja task."""
        _guard_writable_calendar(caldav, calendar_id)
        return await sync.schedule_task(
            task_id=task_id,
            start_datetime=start_datetime,
            duration_minutes=duration_minutes,
            calendar_id=calendar_id,
            color_hex=color_hex,
        )

    @mcp.tool()
    async def link_task_to_event(
        task_id: int,
        event_uid: str,
        link_type: Literal["time_block", "deadline", "related"] = "time_block",
        calendar_id: str | None = None,
    ) -> dict[str, Any]:
        """Link an existing Vikunja task to an existing Radicale event UID in the overlay DB."""
        cal_id = calendar_id
        if not cal_id:
            cal_id, _ = await caldav.find_event_raw(event_uid)
        return db.create_link(
            vikunja_task_id=task_id,
            radicale_event_uid=event_uid,
            calendar_id=cal_id,
            link_type=link_type,
        )

    @mcp.tool()
    async def unlink_task_from_event(link_id: int) -> dict[str, Any]:
        """Remove a task-event link by link_id."""
        return {"deleted": db.delete_link(link_id), "link_id": link_id}

    # ------------------------------------------------------------------
    # Settings (read-only scheduling config), External Subscriptions & Sync
    # ------------------------------------------------------------------
    @mcp.tool()
    async def get_settings() -> dict[str, Any]:
        """Return scheduling-relevant Cadence settings (timezone, working hours, defaults)."""
        stored = db.get_all_settings()
        return {
            "timezone": stored.get("timezone", sync.default_tz),
            "force_timezone": bool(stored.get("force_timezone", True)),
            "clock_format": stored.get("clock_format", "12h"),
            "week_start": stored.get("week_start", 0),
            "working_hours_start": stored.get("working_hours_start", "09:00"),
            "working_hours_end": stored.get("working_hours_end", "17:00"),
            "default_event_duration": int(stored.get("default_event_duration", 60)),
            "default_calendar_id": stored.get("default_calendar_id") or "",
            "default_project_id": stored.get("default_project_id"),
            "hidden_calendars": stored.get("hidden_calendars", []),
            "sync_interval_seconds": int(stored.get("sync_interval_seconds", 45)),
        }

    @mcp.tool()
    async def list_external_calendars() -> list[dict[str, Any]]:
        """List subscribed external .ics calendars with refresh interval, errors, and counts."""
        return db.list_external_calendars()

    @mcp.tool()
    async def sync_external_calendar(sub_id: int) -> dict[str, Any]:
        """Trigger an immediate refresh of an external .ics calendar subscription."""
        if external_calendars is None:
            raise RuntimeError("External calendar service is not configured")
        return await external_calendars.sync_subscription(sub_id, force=True)

    @mcp.tool()
    async def force_sync() -> dict[str, Any]:
        """Refresh all calendar CTags, prune orphaned overlay links/metadata, and return stats."""
        return await sync.force_sync()

    return mcp
