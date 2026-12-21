"""Task-event links, atomic task scheduling, and schedule overview routes."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, status

from cadence.auth import require_ui_auth
from cadence.caldav_client import CalDAVClient
from cadence.db import OverlayDB
from cadence.deps import get_caldav, get_db, get_sync, get_vikunja
from cadence.models import LinkCreate, ScheduleTaskRequest
from cadence.sync_service import SyncService
from cadence.vikunja_client import VikunjaClient

router = APIRouter(
    prefix="/api",
    tags=["links"],
    dependencies=[Depends(require_ui_auth)],
)


@router.get("/links")
async def list_links(
    task_id: int | None = Query(default=None),
    event_uid: str | None = Query(default=None),
    db: OverlayDB = Depends(get_db),
):
    return db.list_links(task_id=task_id, event_uid=event_uid)


@router.post("/links", status_code=status.HTTP_201_CREATED)
async def create_link(
    payload: LinkCreate,
    db: OverlayDB = Depends(get_db),
    caldav: CalDAVClient = Depends(get_caldav),
):
    cal_id = payload.calendar_id
    if not cal_id:
        try:
            cal_id, _ = await caldav.find_event_raw(payload.event_uid)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
    return db.create_link(
        vikunja_task_id=payload.task_id,
        radicale_event_uid=payload.event_uid,
        calendar_id=cal_id,
        link_type=payload.link_type,
    )


@router.delete("/links/{link_id}")
async def delete_link(link_id: int, db: OverlayDB = Depends(get_db)):
    if not db.delete_link(link_id):
        raise HTTPException(status_code=404, detail=f"Link {link_id} not found")
    return {"deleted": True, "link_id": link_id}


@router.post("/schedule-task", status_code=status.HTTP_201_CREATED)
async def schedule_task(payload: ScheduleTaskRequest, sync: SyncService = Depends(get_sync)):
    try:
        return await sync.schedule_task(**payload.model_dump())
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.get("/overview")
async def get_overview(
    start: str = Query(...),
    end: str = Query(...),
    include_done_tasks: bool = Query(default=False),
    sync: SyncService = Depends(get_sync),
    vikunja: VikunjaClient = Depends(get_vikunja),
):
    events = await sync.list_enriched_events(start_str=start, end_str=end, run_orphan_cleanup=True)
    tasks = await sync.list_enriched_tasks(include_done=include_done_tasks)
    projects = await vikunja.list_projects()
    return {"events": events, "tasks": tasks, "projects": projects}


@router.post("/sync/cleanup")
async def trigger_orphan_cleanup(sync: SyncService = Depends(get_sync)):
    return await sync.cleanup_orphans()
