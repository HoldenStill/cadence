"""UI preference persistence, version metadata, and backup/ICS export routes."""

from __future__ import annotations

import asyncio
import io
import json
import os
import re
import zipfile
from datetime import UTC, datetime
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from icalendar import Calendar

from cadence.auth import (
    PASSWORD_HASH_SETTING_KEY,
    PASSWORD_VERSION_SETTING_KEY,
    require_ui_auth,
)
from cadence.caldav_client import CalDAVClient
from cadence.config import Settings, get_settings
from cadence.db import OverlayDB
from cadence.deps import get_caldav, get_db, get_sync, get_vikunja
from cadence.models import SettingsPayload
from cadence.sync_service import SyncService
from cadence.vikunja_client import VikunjaClient

router = APIRouter(
    prefix="/api/settings",
    tags=["settings"],
    dependencies=[Depends(require_ui_auth)],
)

sync_router = APIRouter(
    prefix="/api",
    tags=["sync"],
    dependencies=[Depends(require_ui_auth)],
)


def _read_app_version() -> str:
    env_ver = os.environ.get("CADENCE_VERSION", "").strip()
    if env_ver:
        return env_ver.lstrip("v")
    # Try frontend/package.json so Docker/web builds report the exact release version
    candidates = [
        Path(__file__).resolve().parents[4] / "frontend" / "package.json",
        Path("/app/frontend/package.json"),
    ]
    for pkg_path in candidates:
        if pkg_path.exists():
            try:
                data = json.loads(pkg_path.read_text(encoding="utf-8"))
                ver = str(data.get("version", "")).strip()
                if ver:
                    return ver
            except Exception:
                pass
    return "0.1.8"


def _merge_calendar_ics(cal_name: str, events_map: dict[str, str]) -> bytes:
    merged = Calendar()
    merged.add("prodid", "-//Cadence//Export//EN")
    merged.add("version", "2.0")
    merged.add("x-wr-calname", cal_name)
    seen_tz: set[str] = set()
    for raw in events_map.values():
        try:
            cal = Calendar.from_ical(raw)
        except Exception:
            continue
        for comp in cal.subcomponents:
            if comp.name == "VTIMEZONE":
                tzid = str(comp.get("TZID", ""))
                if tzid and tzid not in seen_tz:
                    seen_tz.add(tzid)
                    merged.add_component(comp)
            elif comp.name == "VEVENT":
                merged.add_component(comp)
    return merged.to_ical()


@sync_router.post("/sync")
async def force_sync(sync: SyncService = Depends(get_sync)):
    return await sync.force_sync()


@sync_router.get("/version")
async def get_version():
    return {"version": _read_app_version()}


@sync_router.get("/export/calendar/{calendar_id}.ics")
async def export_single_calendar(
    calendar_id: str,
    caldav: CalDAVClient = Depends(get_caldav),
):
    cals = await caldav.list_calendars(force_refresh=True)
    target = next((c for c in cals if c["id"] == calendar_id), None)
    if target is None:
        raise HTTPException(status_code=404, detail=f"Calendar '{calendar_id}' not found")
    events_map = await asyncio.to_thread(caldav._get_cached_events_map_sync, target)
    ics_bytes = _merge_calendar_ics(target["name"], events_map)
    safe_name = re.sub(r"[^A-Za-z0-9._-]+", "-", calendar_id).strip("-") or "calendar"
    return Response(
        content=ics_bytes,
        media_type="text/calendar; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{safe_name}.ics"'},
    )


@sync_router.get("/export/backup")
async def export_backup(
    db: OverlayDB = Depends(get_db),
    caldav: CalDAVClient = Depends(get_caldav),
    vikunja: VikunjaClient = Depends(get_vikunja),
    settings: Settings = Depends(get_settings),
):
    cals, projects, labels, tasks = await asyncio.gather(
        caldav.list_calendars(force_refresh=True),
        vikunja.list_projects(include_archived=True),
        vikunja.list_labels(),
        vikunja.list_tasks(include_done=True),
    )
    raw_settings = db.get_all_settings()
    safe_settings = {
        k: v
        for k, v in raw_settings.items()
        if k not in (PASSWORD_HASH_SETTING_KEY, PASSWORD_VERSION_SETTING_KEY)
    }
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(
            "cadence-manifest.json",
            json.dumps(
                {
                    "app": "cadence",
                    "version": _read_app_version(),
                    "exported_at": datetime.now(UTC).isoformat(),
                    "calendars_count": len(cals),
                    "tasks_count": len(tasks),
                    "projects_count": len(projects),
                },
                indent=2,
            ),
        )
        zf.writestr(
            "cadence-settings.json",
            json.dumps(_merge_defaults(safe_settings, settings), indent=2),
        )
        zf.writestr("cadence-projects.json", json.dumps(projects, indent=2))
        zf.writestr("cadence-labels.json", json.dumps(labels, indent=2))
        zf.writestr("cadence-tasks.json", json.dumps(tasks, indent=2))
        zf.writestr("cadence-links.json", json.dumps(db.list_links(), indent=2))
        zf.writestr("cadence-shares.json", json.dumps(db.list_share_feeds(), indent=2))
        for cal in cals:
            events_map = await asyncio.to_thread(caldav._get_cached_events_map_sync, cal)
            safe_id = re.sub(r"[^A-Za-z0-9._-]+", "-", cal["id"]).strip("-") or "calendar"
            zf.writestr(f"calendars/{safe_id}.ics", _merge_calendar_ics(cal["name"], events_map))

    stamp = datetime.now(UTC).strftime("%Y%m%d-%H%M%S")
    return Response(
        content=buf.getvalue(),
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="cadence-backup-{stamp}.zip"'},
    )


def _merge_defaults(stored: dict, settings: Settings) -> dict:
    return {
        "theme": stored.get("theme", "dark"),
        "theme_preset": stored.get("theme_preset", "slate"),
        "custom_accent": stored.get("custom_accent") or "",
        "motion_mode": stored.get("motion_mode", "system"),
        "timezone": stored.get("timezone", settings.cadence_timezone),
        "force_timezone": bool(stored.get("force_timezone", True)),
        "clock_format": stored.get("clock_format", settings.cadence_clock_format),
        "week_start": stored.get("week_start", settings.cadence_week_start),
        "working_hours_start": stored.get("working_hours_start", "09:00"),
        "working_hours_end": stored.get("working_hours_end", "17:00"),
        "default_event_duration": int(stored.get("default_event_duration", 60)),
        "default_calendar_id": stored.get("default_calendar_id") or "",
        "default_project_id": stored.get("default_project_id"),
        "task_view_mode": stored.get("task_view_mode", "tree"),
        "hidden_calendars": stored.get("hidden_calendars", []),
        "sync_interval_seconds": int(stored.get("sync_interval_seconds", 45)),
        "grid_start_hour": int(stored.get("grid_start_hour", 0)),
        "ui_density": stored.get("ui_density", "comfortable"),
        "web_notifications_enabled": bool(stored.get("web_notifications_enabled", False)),
        "default_event_lead_minutes": int(stored.get("default_event_lead_minutes", 15)),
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
