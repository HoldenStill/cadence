"""Task and project routes backed by Vikunja REST API v1."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, status

from cadence.auth import require_ui_auth
from cadence.deps import get_sync, get_vikunja
from cadence.models import ProjectOut, TaskCreate, TaskOut, TaskUpdate
from cadence.sync_service import SyncService
from cadence.vikunja_client import VikunjaClient

router = APIRouter(
    prefix="/api",
    tags=["tasks"],
    dependencies=[Depends(require_ui_auth)],
)


@router.get("/projects", response_model=list[ProjectOut])
async def list_projects(vikunja: VikunjaClient = Depends(get_vikunja)):
    return await vikunja.list_projects()


@router.get("/tasks", response_model=list[TaskOut])
async def list_tasks(
    project_id: int | None = Query(default=None),
    filter: str | None = Query(default=None),
    include_done: bool = Query(default=False),
    sync: SyncService = Depends(get_sync),
):
    return await sync.list_enriched_tasks(
        project_id=project_id,
        filter_str=filter,
        include_done=include_done,
    )


@router.post("/tasks", response_model=TaskOut, status_code=status.HTTP_201_CREATED)
async def create_task(payload: TaskCreate, vikunja: VikunjaClient = Depends(get_vikunja)):
    created = await vikunja.create_task(**payload.model_dump())
    return {**created, "linked_events": []}


@router.patch("/tasks/{task_id}", response_model=TaskOut)
async def update_task(
    task_id: int,
    payload: TaskUpdate,
    sync: SyncService = Depends(get_sync),
    vikunja: VikunjaClient = Depends(get_vikunja),
):
    updated = await vikunja.update_task(task_id, **payload.model_dump(exclude_unset=True))
    enriched = await sync.list_enriched_tasks(include_done=True)
    for t in enriched:
        if t["id"] == task_id:
            return t
    return {**updated, "linked_events": []}


@router.post("/tasks/{task_id}/complete", response_model=TaskOut)
async def complete_task(
    task_id: int,
    done: bool = Query(default=True),
    sync: SyncService = Depends(get_sync),
    vikunja: VikunjaClient = Depends(get_vikunja),
):
    updated = await vikunja.update_task(task_id, done=done)
    enriched = await sync.list_enriched_tasks(include_done=True)
    for t in enriched:
        if t["id"] == task_id:
            return t
    return {**updated, "linked_events": []}


@router.delete("/tasks/{task_id}")
async def delete_task(
    task_id: int,
    delete_linked_events: bool = Query(default=False),
    sync: SyncService = Depends(get_sync),
):
    result = await sync.delete_task_with_links(
        task_id,
        delete_linked_events=delete_linked_events,
    )
    if not result["deleted"]:
        raise HTTPException(status_code=404, detail=f"Task {task_id} not found")
    return result
