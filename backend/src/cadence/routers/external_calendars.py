"""Routes for external .ics / webcal:// calendar subscriptions."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status

from cadence.auth import require_ui_auth
from cadence.db import OverlayDB
from cadence.deps import get_db, get_external_calendars
from cadence.external_calendars import ExternalCalendarService
from cadence.models import (
    ExternalCalendarCreate,
    ExternalCalendarOut,
    ExternalCalendarSyncResult,
    ExternalCalendarUpdate,
)

router = APIRouter(
    prefix="/api/external-calendars",
    tags=["external-calendars"],
    dependencies=[Depends(require_ui_auth)],
)


@router.get("", response_model=list[ExternalCalendarOut])
async def list_external_calendars(db: OverlayDB = Depends(get_db)):
    return db.list_external_calendars()


@router.post("", response_model=ExternalCalendarSyncResult, status_code=status.HTTP_201_CREATED)
async def create_external_calendar(
    payload: ExternalCalendarCreate,
    ext: ExternalCalendarService = Depends(get_external_calendars),
):
    try:
        return await ext.create_subscription(**payload.model_dump())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502, detail=f"Failed to create subscription: {exc}"
        ) from exc


@router.patch("/{sub_id}", response_model=ExternalCalendarOut)
async def update_external_calendar(
    sub_id: int,
    payload: ExternalCalendarUpdate,
    ext: ExternalCalendarService = Depends(get_external_calendars),
):
    try:
        return await ext.update_subscription(sub_id, **payload.model_dump(exclude_unset=True))
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/{sub_id}/sync", response_model=ExternalCalendarSyncResult)
async def sync_external_calendar(
    sub_id: int,
    ext: ExternalCalendarService = Depends(get_external_calendars),
):
    try:
        return await ext.sync_subscription(sub_id, force=True)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.delete("/{sub_id}")
async def delete_external_calendar(
    sub_id: int,
    ext: ExternalCalendarService = Depends(get_external_calendars),
):
    deleted = await ext.delete_subscription(sub_id)
    if not deleted:
        raise HTTPException(status_code=404, detail=f"Subscription {sub_id} not found")
    return {"deleted": True, "id": sub_id}
