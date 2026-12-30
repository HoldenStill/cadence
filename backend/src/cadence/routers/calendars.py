"""Calendar management routes."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status

from cadence.auth import require_ui_auth
from cadence.caldav_client import CalDAVClient
from cadence.deps import get_caldav, get_sync
from cadence.models import CalendarCreate, CalendarInfo, CalendarUpdate
from cadence.sync_service import SyncService

router = APIRouter(
    prefix="/api/calendars",
    tags=["calendars"],
    dependencies=[Depends(require_ui_auth)],
)


@router.get("", response_model=list[CalendarInfo])
async def list_calendars(caldav: CalDAVClient = Depends(get_caldav)):
    return await caldav.list_calendars()


@router.post("", response_model=CalendarInfo, status_code=status.HTTP_201_CREATED)
async def create_calendar(payload: CalendarCreate, caldav: CalDAVClient = Depends(get_caldav)):
    try:
        return await caldav.create_calendar(
            name=payload.name,
            color_hex=payload.color_hex,
            slug=payload.slug,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.patch("/{calendar_id}", response_model=CalendarInfo)
async def update_calendar(
    calendar_id: str,
    payload: CalendarUpdate,
    caldav: CalDAVClient = Depends(get_caldav),
):
    if caldav.is_subscription_calendar(calendar_id):
        raise HTTPException(
            status_code=403,
            detail="Manage subscribed calendars under Subscriptions & Import",
        )
    try:
        return await caldav.update_calendar(
            calendar_id=calendar_id,
            name=payload.name,
            color_hex=payload.color_hex,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.delete("/{calendar_id}")
async def delete_calendar(
    calendar_id: str,
    caldav: CalDAVClient = Depends(get_caldav),
    sync: SyncService = Depends(get_sync),
):
    if caldav.is_subscription_calendar(calendar_id):
        raise HTTPException(
            status_code=403,
            detail="Delete subscribed calendars under Subscriptions & Import",
        )
    result = await sync.delete_calendar_with_cleanup(calendar_id)
    if not result["deleted"]:
        raise HTTPException(status_code=404, detail=f"Calendar '{calendar_id}' not found")
    return result
