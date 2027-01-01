"""Live integration tests covering QA remediation fixes (BUG-01, BUG-09, BUG-12, GAP-01..03, 07)."""

from __future__ import annotations

import io
import json
import os
import zipfile

import pytest


@pytest.mark.asyncio
async def test_recurring_task_complete_preserves_metadata(authed_client):
    """BUG-01: Completing & reopening a recurring task must preserve color/repeat/due/reminders."""
    create_resp = await authed_client.post(
        "/api/tasks",
        json={
            "title": "QA Recurring Task",
            "due_date": "2027-01-01",
            "hex_color": "#D46A7E",
            "repeat_after": 86400,
            "repeat_mode": 0,
            "reminders": [{"relative_period": -3600, "relative_to": "due_date"}],
        },
    )
    assert create_resp.status_code == 201
    task_id = create_resp.json()["id"]
    try:
        comp_resp = await authed_client.post(f"/api/tasks/{task_id}/complete?done=true")
        assert comp_resp.status_code == 200
        completed = comp_resp.json()
        assert completed["done"] is False
        assert completed["due_date"].startswith("2027-01-02")
        assert completed["hex_color"].upper() == "#D46A7E"
        assert completed["repeat_after"] == 86400
        assert len(completed["reminders"]) == 1

        # Re-open / toggle partial flag must not wipe metadata either
        fav_resp = await authed_client.patch(f"/api/tasks/{task_id}", json={"is_favorite": True})
        assert fav_resp.status_code == 200
        after_fav = fav_resp.json()
        assert after_fav["hex_color"].upper() == "#D46A7E"
        assert after_fav["repeat_after"] == 86400
        assert after_fav["due_date"].startswith("2027-01-02")
        assert len(after_fav["reminders"]) == 1
        assert after_fav["is_favorite"] is True

        reopen_resp = await authed_client.post(f"/api/tasks/{task_id}/complete?done=false")
        assert reopen_resp.status_code == 200
        reopened = reopen_resp.json()
        assert reopened["hex_color"].upper() == "#D46A7E"
        assert reopened["repeat_after"] == 86400
        assert reopened["due_date"].startswith("2027-01-02")
        assert len(reopened["reminders"]) == 1
    finally:
        await authed_client.delete(f"/api/tasks/{task_id}")


@pytest.mark.asyncio
async def test_kanban_bucket_rename_reorder_and_delete(authed_client):
    """BUG-12 & GAP-03: Kanban bucket CRUD + manual task reorder persistence."""
    proj_resp = await authed_client.post("/api/projects", json={"title": "QA Kanban Proj"})
    assert proj_resp.status_code == 201
    pid = proj_resp.json()["id"]
    try:
        buckets = (await authed_client.get(f"/api/projects/{pid}/buckets")).json()
        assert len(buckets) >= 2
        first_bid = buckets[0]["id"]

        created_b = await authed_client.post(
            f"/api/projects/{pid}/buckets", json={"title": "Review"}
        )
        assert created_b.status_code == 201
        new_bid = created_b.json()["id"]

        renamed_b = await authed_client.patch(
            f"/api/projects/{pid}/buckets/{new_bid}", json={"title": "In Review"}
        )
        assert renamed_b.status_code == 200
        assert renamed_b.json()["title"] == "In Review"

        t1 = (
            await authed_client.post("/api/tasks", json={"title": "Card 1", "project_id": pid})
        ).json()["id"]
        t2 = (
            await authed_client.post("/api/tasks", json={"title": "Card 2", "project_id": pid})
        ).json()["id"]

        reorder_1 = await authed_client.post(
            f"/api/projects/{pid}/buckets/{first_bid}/reorder",
            json={"task_ids": [t2, t1]},
        )
        assert reorder_1.status_code == 200
        assert reorder_1.json()[str(first_bid)][:2] == [t2, t1]

        reorder_2 = await authed_client.post(
            f"/api/projects/{pid}/buckets/{first_bid}/reorder",
            json={"task_ids": [t1, t2]},
        )
        assert reorder_2.status_code == 200
        assert reorder_2.json()[str(first_bid)][:2] == [t1, t2]

        del_b = await authed_client.delete(f"/api/projects/{pid}/buckets/{new_bid}")
        assert del_b.status_code == 200
    finally:
        await authed_client.delete(f"/api/projects/{pid}")


@pytest.mark.asyncio
async def test_subtask_override_and_cascade_project(authed_client):
    """BUG-09: Subtask inherits unsaved parent project override and parent move can cascade."""
    p1 = (await authed_client.post("/api/projects", json={"title": "QA SubSrc"})).json()["id"]
    p2 = (await authed_client.post("/api/projects", json={"title": "QA SubDst"})).json()["id"]
    try:
        parent = (
            await authed_client.post("/api/tasks", json={"title": "Parent", "project_id": p1})
        ).json()
        st = (
            await authed_client.post(
                f"/api/tasks/{parent['id']}/subtasks",
                json={"title": "Child", "project_id": p2},
            )
        ).json()
        assert st["project_id"] == p2

        st2 = (
            await authed_client.post(
                f"/api/tasks/{parent['id']}/subtasks",
                json={"title": "Child2"},
            )
        ).json()
        assert st2["project_id"] == p1

        moved = (
            await authed_client.patch(
                f"/api/tasks/{parent['id']}",
                json={"project_id": p2, "cascade_subtasks_project": True},
            )
        ).json()
        assert moved["project_id"] == p2
        tasks_all = (await authed_client.get("/api/tasks?include_done=true")).json()
        child2 = next(t for t in tasks_all if t["id"] == st2["id"])
        assert child2["project_id"] == p2
    finally:
        await authed_client.delete(f"/api/projects/{p1}")
        await authed_client.delete(f"/api/projects/{p2}")


@pytest.mark.asyncio
async def test_password_change_reset_version_and_backup_export(authed_client):
    """GAP-01, GAP-02, GAP-07: password override, version endpoint, and zip backup."""
    ver = await authed_client.get("/api/version")
    assert ver.status_code == 200
    assert ver.json()["version"]

    orig_pw = os.environ["CADENCE_UI_PASSWORD"]
    sess0 = (await authed_client.get("/api/auth/session")).json()
    assert sess0["password_source"] == "env"

    ch = await authed_client.post(
        "/api/auth/change-password",
        json={"current_password": orig_pw, "new_password": "new-strong-password-123"},
    )
    assert ch.status_code == 200
    assert ch.json()["password_source"] == "custom"

    # Old env password fails; new custom password succeeds
    bad = await authed_client.post("/api/auth/login", json={"password": orig_pw})
    assert bad.status_code == 401
    good = await authed_client.post(
        "/api/auth/login", json={"password": "new-strong-password-123"}
    )
    assert good.status_code == 200

    # Backup zip contains expected files and omits password hash
    exp = await authed_client.get("/api/export/backup")
    assert exp.status_code == 200
    assert exp.headers["content-type"].startswith("application/zip")
    with zipfile.ZipFile(io.BytesIO(exp.content)) as zf:
        names = set(zf.namelist())
        assert "cadence-manifest.json" in names
        assert "cadence-settings.json" in names
        assert "cadence-tasks.json" in names
        assert "cadence-links.json" in names
        settings_json = json.loads(zf.read("cadence-settings.json"))
        assert "ui_password_hash" not in settings_json

    # Reset back to env password
    rst = await authed_client.request(
        "DELETE",
        "/api/auth/password-override",
        json={"current_password": "new-strong-password-123"},
    )
    assert rst.status_code == 200
    assert rst.json()["password_source"] == "env"
