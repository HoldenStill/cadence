"""UI preference persistence routes."""

from __future__ import annotations

from fastapi import APIRouter, Depends

from cadence.auth import require_ui_auth
from cadence.config import Settings, get_settings
from cadence.db import OverlayDB
from cadence.deps import get_db, get_sync
from cadence.models import SettingsPayload
from cadence.sync_service import SyncService

router = APIRouter(
    prefix="/api/settings",
    tags=["settings"],
    dependencies=[Depends(require_ui_auth)],
)

sync_router = APIRouter(
    prefix="/api/sync",
    tags=["sync"],
    dependencies=[Depends(require_ui_auth)],
)


@sync_router.post("")
async def force_sync(sync: SyncService = Depends(get_sync)):
    return await sync.force_sync()


def _merge_defaults(stored: dict, settings: Settings) -> dict:
    return {
        "theme": stored.get("theme", "dark"),
        "timezone": stored.get("timezone", settings.cadence_timezone),
        "clock_format": stored.get("clock_format", settings.cadence_clock_format),
        "week_start": stored.get("week_start", settings.cadence_week_start),
        "task_view_mode": stored.get("task_view_mode", "tree"),
        "hidden_calendars": stored.get("hidden_calendars", []),
    }


@router.get("")
async def get_ui_settings(
    db: OverlayDB = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    return _merge_defaults(db.get_all_settings(), settings)


@router.patch("")
async def update_ui_settings(
    payload: SettingsPayload,
    db: OverlayDB = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    updates = payload.model_dump(exclude_unset=True)
    stored = db.set_settings(updates) if updates else db.get_all_settings()
    return _merge_defaults(stored, settings)
