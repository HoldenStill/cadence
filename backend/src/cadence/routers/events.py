"""Event CRUD, recurrence scopes, completion toggle, and free-slot routes."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, status

from cadence.auth import require_ui_auth
from cadence.caldav_client import CalDAVClient
from cadence.deps import get_caldav, get_sync
from cadence.external_calendars import MAX_ICS_BYTES, import_ics_into_calendar
from cadence.models import (
    EventCreate,
    EventOut,
    EventUpdate,
    FreeSlot,
    IcsImportRequest,
    IcsImportResult,
    RecurrenceScope,
)
from cadence.sync_service import SyncService

router = APIRouter(
    prefix="/api/events",
    tags=["events"],
    dependencies=[Depends(require_ui_auth)],
)


@router.get("", response_model=list[EventOut])
async def list_events(
    start: str = Query(..., description="ISO date or datetime range start"),
    end: str = Query(..., description="ISO date or datetime range end"),
    calendar_ids: str | None = Query(default=None, description="Comma-separated calendar IDs"),
    cleanup: bool = Query(default=True),
    sync: SyncService = Depends(get_sync),
):
    ids = [c.strip() for c in calendar_ids.split(",") if c.strip()] if calendar_ids else None
    return await sync.list_enriched_events(
        start_str=start,
        end_str=end,
        calendar_ids=ids,
        run_orphan_cleanup=cleanup,
    )


@router.get("/free-slots", response_model=list[FreeSlot])
async def find_free_slots(
    date: str = Query(..., description="YYYY-MM-DD"),
    duration_minutes: int = Query(default=30, ge=5, le=1440),
    working_hours_start: str = Query(default="09:00"),
    working_hours_end: str = Query(default="17:00"),
    calendar_ids: str | None = Query(default=None),
    sync: SyncService = Depends(get_sync),
):
    ids = [c.strip() for c in calendar_ids.split(",") if c.strip()] if calendar_ids else None
    return await sync.find_free_slots(
        target_date=date,
        duration_minutes=duration_minutes,
        working_hours_start=working_hours_start,
        working_hours_end=working_hours_end,
        calendar_ids=ids,
    )


@router.get("/cache-stats")
async def cache_stats(caldav: CalDAVClient = Depends(get_caldav)):
    return {"hits": caldav.cache_hits, "misses": caldav.cache_misses}


@router.get("/{event_uid}/raw")
async def get_event_raw_ics(
    event_uid: str,
    calendar_id: str | None = Query(default=None),
    caldav: CalDAVClient = Depends(get_caldav),
):
    try:
        ics = await caldav.get_raw_ics(event_uid, calendar_id)
        return {"uid": event_uid, "ics": ics}
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/import-ics", response_model=IcsImportResult)
async def import_ics_events(
    payload: IcsImportRequest,
    caldav: CalDAVClient = Depends(get_caldav),
):
    raw_bytes = payload.ics_text.encode("utf-8")
    if len(raw_bytes) > MAX_ICS_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f".ics payload exceeds {MAX_ICS_BYTES // (1024 * 1024)} MB limit",
        )
    try:
        return await import_ics_into_calendar(
            caldav,
            calendar_id=payload.calendar_id,
            raw_bytes=raw_bytes,
            mode=payload.mode,
        )
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("", response_model=EventOut, status_code=status.HTTP_201_CREATED)
async def create_event(
    payload: EventCreate,
    caldav: CalDAVClient = Depends(get_caldav),
    sync: SyncService = Depends(get_sync),
):
    if caldav.is_subscription_calendar(payload.calendar_id):
        raise HTTPException(status_code=403, detail="Subscribed calendars are read-only")
    try:
        return await sync.create_event_with_metadata(**payload.model_dump())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.patch("/{event_uid}")
async def update_event(
    event_uid: str,
    payload: EventUpdate,
    caldav: CalDAVClient = Depends(get_caldav),
    sync: SyncService = Depends(get_sync),
):
    if caldav.is_subscription_calendar(payload.calendar_id) or caldav.is_subscription_calendar(
        payload.target_calendar_id
    ):
        raise HTTPException(status_code=403, detail="Subscribed calendars are read-only")
    try:
        return await sync.update_event_with_metadata(uid=event_uid, **payload.model_dump())
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/{event_uid}/complete")
async def complete_event(
    event_uid: str,
    done: bool = Query(default=True),
    sync: SyncService = Depends(get_sync),
):
    return await sync.toggle_event_completion(uid=event_uid, done=done)


@router.delete("/{event_uid}")
async def delete_event(
    event_uid: str,
    calendar_id: str | None = Query(default=None),
    scope: RecurrenceScope = Query(default="all"),
    occurrence_start: str | None = Query(default=None),
    delete_linked_tasks: bool = Query(default=False),
    caldav: CalDAVClient = Depends(get_caldav),
    sync: SyncService = Depends(get_sync),
):
    if caldav.is_subscription_calendar(calendar_id):
        raise HTTPException(status_code=403, detail="Subscribed calendars are read-only")
    try:
        return await sync.delete_event_with_links(
            uid=event_uid,
            calendar_id=calendar_id,
            scope=scope,
            occurrence_start=occurrence_start,
            delete_linked_tasks=delete_linked_tasks,
        )
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
