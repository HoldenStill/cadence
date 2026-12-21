"""Stateless Streamable HTTP FastMCP server exposing exactly 12 high-leverage tools."""

from __future__ import annotations

from typing import Any, Literal

from fastmcp import FastMCP

from cadence.caldav_client import CalDAVClient
from cadence.db import OverlayDB
from cadence.sync_service import SyncService
from cadence.vikunja_client import VikunjaClient


def build_mcp_server(
    sync: SyncService,
    caldav: CalDAVClient,
    vikunja: VikunjaClient,
    db: OverlayDB,
) -> FastMCP:
    """Create the Cadence FastMCP instance with 12 typed tools."""
    mcp = FastMCP(name="Cadence")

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
    async def list_calendars() -> list[dict[str, Any]]:
        """List all Radicale calendars with id, name, color_hex, read_only flag, and ctag."""
        return await caldav.list_calendars()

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
    ) -> dict[str, Any]:
        """Create a CalDAV event. Supports optional RFC 5545 RRULE, timezone, and hex color."""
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
        )

    @mcp.tool()
    async def update_event(
        event_uid: str,
        calendar_id: str | None = None,
        scope: Literal["all", "single", "following"] = "all",
        occurrence_start: str | None = None,
        title: str | None = None,
        start_datetime: str | None = None,
        end_datetime: str | None = None,
        rrule: str | None = None,
        color_hex: str | None = None,
        description: str | None = None,
        location: str | None = None,
    ) -> dict[str, Any]:
        """Update an event or recurring series ('all', 'single', or 'following' scope)."""
        return await sync.update_event_with_metadata(
            uid=event_uid,
            calendar_id=calendar_id,
            scope=scope,
            occurrence_start=occurrence_start,
            title=title,
            start_datetime=start_datetime,
            end_datetime=end_datetime,
            rrule=rrule,
            color_hex=color_hex,
            description=description,
            location=location,
        )

    @mcp.tool()
    async def delete_event(
        event_uid: str,
        calendar_id: str | None = None,
        scope: Literal["all", "single", "following"] = "all",
        occurrence_start: str | None = None,
        delete_linked_tasks: bool = False,
    ) -> dict[str, Any]:
        """Delete an event or occurrence; optionally delete linked tasks (default false)."""
        return await sync.delete_event_with_links(
            uid=event_uid,
            calendar_id=calendar_id,
            scope=scope,
            occurrence_start=occurrence_start,
            delete_linked_tasks=delete_linked_tasks,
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
    async def create_task(
        title: str,
        project_id: int | None = None,
        description: str | None = None,
        due_date: str | None = None,
        priority: int | None = None,
        labels: list[str] | None = None,
    ) -> dict[str, Any]:
        """Create a task in Vikunja (defaults to Inbox project if project_id is omitted)."""
        return await vikunja.create_task(
            title=title,
            project_id=project_id,
            description=description,
            due_date=due_date,
            priority=priority,
            labels=labels,
        )

    @mcp.tool()
    async def update_task(
        task_id: int,
        title: str | None = None,
        description: str | None = None,
        due_date: str | None = None,
        priority: int | None = None,
        done: bool | None = None,
        project_id: int | None = None,
    ) -> dict[str, Any]:
        """Update fields on an existing Vikunja task."""
        return await vikunja.update_task(
            task_id,
            title=title,
            description=description,
            due_date=due_date,
            priority=priority,
            done=done,
            project_id=project_id,
        )

    @mcp.tool()
    async def complete_task(task_id: int, done: bool = True) -> dict[str, Any]:
        """Mark a Vikunja task complete (done=True) or reopen it (done=False)."""
        return await vikunja.update_task(task_id, done=done)

    @mcp.tool()
    async def schedule_task(
        task_id: int,
        start_datetime: str,
        duration_minutes: int = 60,
        calendar_id: str | None = None,
        color_hex: str | None = None,
    ) -> dict[str, Any]:
        """Atomically create a CalDAV time-block event and link it to a Vikunja task."""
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

    return mcp
