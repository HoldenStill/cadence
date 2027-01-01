"""Task, project, bucket, label, and subtask routes backed by Vikunja REST API v1."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, status

from cadence.auth import require_ui_auth
from cadence.db import OverlayDB
from cadence.deps import get_db, get_sync, get_vikunja
from cadence.models import (
    BucketCreate,
    BucketOut,
    BucketReorderRequest,
    BucketUpdate,
    LabelCreate,
    LabelOut,
    LabelUpdate,
    ProjectCreate,
    ProjectOut,
    ProjectUpdate,
    SubtaskCreate,
    SubtaskOut,
    TaskCreate,
    TaskOut,
    TaskParentUpdate,
    TaskUpdate,
)
from cadence.sync_service import SyncService
from cadence.vikunja_client import VikunjaClient

router = APIRouter(
    prefix="/api",
    tags=["tasks"],
    dependencies=[Depends(require_ui_auth)],
)


# ------------------------------------------------------------------
# Projects & Kanban Buckets
# ------------------------------------------------------------------
@router.get("/projects", response_model=list[ProjectOut])
async def list_projects(
    include_archived: bool = Query(default=False),
    vikunja: VikunjaClient = Depends(get_vikunja),
):
    return await vikunja.list_projects(include_archived=include_archived)


@router.post("/projects", response_model=ProjectOut, status_code=status.HTTP_201_CREATED)
async def create_project(payload: ProjectCreate, vikunja: VikunjaClient = Depends(get_vikunja)):
    return await vikunja.create_project(**payload.model_dump())


@router.patch("/projects/{project_id}", response_model=ProjectOut)
async def update_project(
    project_id: int,
    payload: ProjectUpdate,
    vikunja: VikunjaClient = Depends(get_vikunja),
):
    return await vikunja.update_project(project_id, **payload.model_dump(exclude_unset=True))


@router.delete("/projects/{project_id}")
async def delete_project(project_id: int, vikunja: VikunjaClient = Depends(get_vikunja)):
    deleted = await vikunja.delete_project(project_id)
    if not deleted:
        raise HTTPException(status_code=404, detail=f"Project {project_id} not found")
    return {"deleted": True, "project_id": project_id}


@router.get("/projects/{project_id}/buckets", response_model=list[BucketOut])
async def list_project_buckets(
    project_id: int,
    vikunja: VikunjaClient = Depends(get_vikunja),
):
    return await vikunja.list_project_buckets(project_id)


@router.get("/projects/{project_id}/kanban-map")
async def get_project_kanban_map(
    project_id: int,
    vikunja: VikunjaClient = Depends(get_vikunja),
):
    return await vikunja.get_kanban_bucket_map(project_id)


@router.post(
    "/projects/{project_id}/buckets",
    response_model=BucketOut,
    status_code=status.HTTP_201_CREATED,
)
async def create_project_bucket(
    project_id: int,
    payload: BucketCreate,
    vikunja: VikunjaClient = Depends(get_vikunja),
):
    try:
        return await vikunja.create_project_bucket(project_id, payload.title)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.patch("/projects/{project_id}/buckets/{bucket_id}", response_model=BucketOut)
async def update_project_bucket(
    project_id: int,
    bucket_id: int,
    payload: BucketUpdate,
    vikunja: VikunjaClient = Depends(get_vikunja),
):
    try:
        return await vikunja.update_project_bucket(
            project_id,
            bucket_id,
            **payload.model_dump(exclude_unset=True),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/projects/{project_id}/buckets/{bucket_id}")
async def delete_project_bucket(
    project_id: int,
    bucket_id: int,
    vikunja: VikunjaClient = Depends(get_vikunja),
):
    try:
        deleted = await vikunja.delete_project_bucket(project_id, bucket_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not deleted:
        raise HTTPException(status_code=404, detail=f"Bucket {bucket_id} not found")
    return {"deleted": True, "bucket_id": bucket_id}


@router.post("/projects/{project_id}/buckets/{bucket_id}/reorder")
async def reorder_bucket_tasks(
    project_id: int,
    bucket_id: int,
    payload: BucketReorderRequest,
    vikunja: VikunjaClient = Depends(get_vikunja),
):
    try:
        return await vikunja.reorder_bucket_tasks(project_id, bucket_id, payload.task_ids)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


# ------------------------------------------------------------------
# Labels
# ------------------------------------------------------------------
@router.get("/labels", response_model=list[LabelOut])
async def list_labels(vikunja: VikunjaClient = Depends(get_vikunja)):
    return await vikunja.list_labels()


@router.post("/labels", response_model=LabelOut, status_code=status.HTTP_201_CREATED)
async def create_label(payload: LabelCreate, vikunja: VikunjaClient = Depends(get_vikunja)):
    return await vikunja.create_label(title=payload.title, hex_color=payload.hex_color)


@router.patch("/labels/{label_id}", response_model=LabelOut)
async def update_label(
    label_id: int,
    payload: LabelUpdate,
    vikunja: VikunjaClient = Depends(get_vikunja),
):
    return await vikunja.update_label(label_id, **payload.model_dump(exclude_unset=True))


@router.delete("/labels/{label_id}")
async def delete_label(label_id: int, vikunja: VikunjaClient = Depends(get_vikunja)):
    deleted = await vikunja.delete_label(label_id)
    if not deleted:
        raise HTTPException(status_code=404, detail=f"Label {label_id} not found")
    return {"deleted": True, "label_id": label_id}


# ------------------------------------------------------------------
# Tasks, Labels Attach/Detach, and Subtasks
# ------------------------------------------------------------------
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
async def create_task(
    payload: TaskCreate,
    vikunja: VikunjaClient = Depends(get_vikunja),
    db: OverlayDB = Depends(get_db),
):
    data = payload.model_dump()
    estimate = data.pop("estimate_minutes", None)
    created = await vikunja.create_task(**data)
    if estimate is not None:
        db.upsert_task_metadata(created["id"], estimate_minutes=estimate)
    return {**created, "estimate_minutes": estimate, "linked_events": []}


@router.patch("/tasks/{task_id}", response_model=TaskOut)
async def update_task(
    task_id: int,
    payload: TaskUpdate,
    sync: SyncService = Depends(get_sync),
    vikunja: VikunjaClient = Depends(get_vikunja),
    db: OverlayDB = Depends(get_db),
):
    data = payload.model_dump(exclude_unset=True)
    has_est = "estimate_minutes" in data
    est = data.pop("estimate_minutes", None)
    cascade_subtasks = bool(data.pop("cascade_subtasks_project", False))

    bucket_id = data.pop("bucket_id", None)
    if data:
        updated = await vikunja.update_task(task_id, **data)
    else:
        updated = await vikunja.get_task(task_id)
        if not updated:
            raise HTTPException(status_code=404, detail=f"Task {task_id} not found")

    if cascade_subtasks and "project_id" in data and data["project_id"] is not None:
        target_pid = int(data["project_id"])
        all_tasks = await sync.list_enriched_tasks(include_done=True)
        by_parent: dict[int, list[int]] = {}
        for t in all_tasks:
            if t.get("parent_task_id") is not None:
                by_parent.setdefault(int(t["parent_task_id"]), []).append(int(t["id"]))
        stack = list(by_parent.get(task_id, []))
        seen: set[int] = {task_id}
        while stack:
            cid = stack.pop()
            if cid in seen:
                continue
            seen.add(cid)
            await vikunja.update_task(cid, project_id=target_pid)
            stack.extend(by_parent.get(cid, []))

    if has_est:
        db.upsert_task_metadata(task_id, estimate_minutes=est or None)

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


@router.post("/tasks/{task_id}/labels/{label_id}")
async def attach_task_label(
    task_id: int,
    label_id: int,
    vikunja: VikunjaClient = Depends(get_vikunja),
):
    await vikunja.attach_label(task_id, label_id)
    return {"attached": True, "task_id": task_id, "label_id": label_id}


@router.delete("/tasks/{task_id}/labels/{label_id}")
async def detach_task_label(
    task_id: int,
    label_id: int,
    vikunja: VikunjaClient = Depends(get_vikunja),
):
    await vikunja.detach_label(task_id, label_id)
    return {"detached": True, "task_id": task_id, "label_id": label_id}


def validate_reparent(
    tasks_by_id: dict[int, dict],
    task_id: int,
    new_parent_id: int | None,
) -> None:
    """Validate that nesting task_id under new_parent_id does not fail or create a cycle."""
    if task_id not in tasks_by_id:
        raise LookupError(f"Task {task_id} not found")
    if new_parent_id is None:
        return
    if new_parent_id == task_id:
        raise ValueError("A task cannot be a subtask of itself")
    if new_parent_id not in tasks_by_id:
        raise LookupError(f"Parent task {new_parent_id} not found")

    cursor: int | None = new_parent_id
    visited: set[int] = set()
    while cursor is not None and cursor not in visited:
        visited.add(cursor)
        parent = tasks_by_id.get(cursor)
        if not parent:
            break
        next_parent = parent.get("parent_task_id")
        if next_parent is None:
            break
        next_id = int(next_parent)
        if next_id == task_id:
            raise ValueError("Cannot nest a task under one of its own subtasks")
        cursor = next_id


@router.put("/tasks/{task_id}/parent", response_model=TaskOut)
async def set_task_parent(
    task_id: int,
    payload: TaskParentUpdate,
    sync: SyncService = Depends(get_sync),
    vikunja: VikunjaClient = Depends(get_vikunja),
):
    tasks = await sync.list_enriched_tasks(include_done=True)
    by_id = {int(t["id"]): t for t in tasks}
    new_parent_id = payload.parent_task_id
    try:
        validate_reparent(by_id, task_id, new_parent_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    old_parent_raw = by_id[task_id].get("parent_task_id")
    old_parent_id = int(old_parent_raw) if old_parent_raw is not None else None

    if old_parent_id != new_parent_id:
        if old_parent_id is not None:
            await vikunja.detach_subtask(old_parent_id, task_id)
        if new_parent_id is not None:
            try:
                await vikunja.attach_subtask(new_parent_id, task_id)
            except Exception:
                # Roll back old parent so the task isn't silently orphaned
                if old_parent_id is not None:
                    await vikunja.attach_subtask(old_parent_id, task_id)
                raise

    enriched = await sync.list_enriched_tasks(include_done=True)
    for t in enriched:
        if int(t["id"]) == task_id:
            return t
    raise HTTPException(status_code=404, detail=f"Task {task_id} not found")


@router.post(
    "/tasks/{task_id}/subtasks",
    response_model=SubtaskOut,
    status_code=status.HTTP_201_CREATED,
)
async def create_subtask(
    task_id: int,
    payload: SubtaskCreate,
    vikunja: VikunjaClient = Depends(get_vikunja),
):
    try:
        return await vikunja.create_subtask(
            task_id,
            payload.title,
            project_id=payload.project_id,
            hex_color=payload.hex_color,
            due_date=payload.due_date,
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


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
