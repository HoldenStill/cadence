"""End-to-end live integration tests against Radicale & Vikunja for new features:
- Subtask reparenting (`PUT /api/tasks/{id}/parent` + Vikunja relation PUT/DELETE)
- Event RFC 5545 VALARM reminders (`reminder_minutes`)
- Vikunja native task reminders (relative-to-due + absolute)
- All 20 new MCP tools via stateless Streamable HTTP `/mcp/`
"""

from __future__ import annotations

import json
import os
import uuid
from typing import Any

from httpx import ASGITransport, AsyncClient

MCP_HEADERS = {
    "Accept": "application/json, text/event-stream",
    "Content-Type": "application/json",
}


def _parse_mcp_response(resp) -> dict[str, Any]:
    ct = resp.headers.get("content-type", "")
    if "application/json" in ct:
        return resp.json()
    for line in resp.text.splitlines():
        if line.startswith("data:"):
            data = line[5:].strip()
            if data:
                return json.loads(data)
    raise AssertionError(f"Could not parse MCP response ({ct}): {resp.text[:300]}")


async def _call_tool(
    client: AsyncClient,
    token: str,
    name: str,
    arguments: dict[str, Any],
    req_id: int = 1,
    *,
    expect_error: bool = False,
) -> Any:
    resp = await client.post(
        "/mcp/",
        headers={**MCP_HEADERS, "Authorization": f"Bearer {token}"},
        json={
            "jsonrpc": "2.0",
            "id": req_id,
            "method": "tools/call",
            "params": {"name": name, "arguments": arguments},
        },
    )
    assert resp.status_code == 200, f"MCP HTTP error ({resp.status_code}): {resp.text}"
    body = _parse_mcp_response(resp)
    if expect_error:
        assert "error" in body or body.get("result", {}).get("isError"), (
            f"Expected MCP error for {name}, got: {body}"
        )
        return body
    assert "error" not in body, f"MCP {name} JSON-RPC error: {body}"
    res = body["result"]
    assert not res.get("isError"), f"MCP {name} tool error: {res}"
    if res.get("structuredContent") is not None:
        sc = res["structuredContent"]
        if isinstance(sc, dict) and list(sc.keys()) == ["result"]:
            return sc["result"]
        return sc
    content = res.get("content", [])
    assert content and content[0].get("type") == "text", f"Unexpected output for {name}: {res}"
    return json.loads(content[0]["text"])


async def test_live_task_reparenting_and_cycle_rejection(authed_client):
    suffix = uuid.uuid4().hex[:6]
    created_ids: list[int] = []
    try:
        async def _mk(title: str) -> int:
            r = await authed_client.post("/api/tasks", json={"title": f"{title} {suffix}"})
            assert r.status_code == 201, r.text
            tid = r.json()["id"]
            created_ids.append(tid)
            return tid

        parent_a = await _mk("Set up drumkit")
        parent_b = await _mk("Studio setup")
        child = await _mk("Add drumset sounds")
        grandchild = await _mk("Map hi-hat MIDI")

        # Nest child -> parent_a
        r1 = await authed_client.put(
            f"/api/tasks/{child}/parent", json={"parent_task_id": parent_a}
        )
        assert r1.status_code == 200, r1.text
        assert r1.json()["parent_task_id"] == parent_a
        assert f"Set up drumkit {suffix}" in (r1.json()["parent_task_title"] or "")

        # Nest grandchild -> child
        r2 = await authed_client.put(
            f"/api/tasks/{grandchild}/parent", json={"parent_task_id": child}
        )
        assert r2.status_code == 200, r2.text
        assert r2.json()["parent_task_id"] == child

        # Cycle rejections (self, direct, deep)
        assert (
            await authed_client.put(f"/api/tasks/{child}/parent", json={"parent_task_id": child})
        ).status_code == 400
        assert (
            await authed_client.put(
                f"/api/tasks/{child}/parent", json={"parent_task_id": grandchild}
            )
        ).status_code == 400
        assert (
            await authed_client.put(
                f"/api/tasks/{parent_a}/parent", json={"parent_task_id": grandchild}
            )
        ).status_code == 400

        # Reparent child from parent_a -> parent_b (exercises Vikunja DELETE + PUT relation)
        r3 = await authed_client.put(
            f"/api/tasks/{child}/parent", json={"parent_task_id": parent_b}
        )
        assert r3.status_code == 200, r3.text
        assert r3.json()["parent_task_id"] == parent_b

        all_tasks = (await authed_client.get("/api/tasks", params={"include_done": "true"})).json()
        by_id = {t["id"]: t for t in all_tasks}
        assert not any(st["id"] == child for st in by_id[parent_a]["subtasks"])
        assert any(st["id"] == child for st in by_id[parent_b]["subtasks"])

        # Promote child back to top-level
        r4 = await authed_client.put(f"/api/tasks/{child}/parent", json={"parent_task_id": None})
        assert r4.status_code == 200, r4.text
        assert r4.json()["parent_task_id"] is None

        all_after = (await authed_client.get("/api/tasks", params={"include_done": "true"})).json()
        by_id_after = {t["id"]: t for t in all_after}
        assert not any(st["id"] == child for st in by_id_after[parent_b]["subtasks"])
    finally:
        for tid in reversed(created_ids):
            await authed_client.delete(f"/api/tasks/{tid}")


async def test_live_event_valarm_and_task_native_reminders(authed_client):
    suffix = uuid.uuid4().hex[:6]
    uid = None
    cal_id = None
    task_id = None
    try:
        # 1. Invalid reminder offset -> 400
        r_bad = await authed_client.post(
            "/api/events",
            json={
                "title": f"Bad Alarm {suffix}",
                "start_datetime": "2027-02-10T10:00:00-06:00",
                "end_datetime": "2027-02-10T11:00:00-06:00",
                "reminder_minutes": [-5],
            },
        )
        assert r_bad.status_code == 400

        # 2. Event VALARM round-trip
        r_ev = await authed_client.post(
            "/api/events",
            json={
                "title": f"Alarm Event {suffix}",
                "start_datetime": "2027-02-10T10:00:00-06:00",
                "end_datetime": "2027-02-10T11:00:00-06:00",
                "reminder_minutes": [60, 15, 0],
            },
        )
        assert r_ev.status_code == 201, r_ev.text
        ev = r_ev.json()
        uid, cal_id = ev["uid"], ev["calendar_id"]
        assert ev["reminder_minutes"] == [0, 15, 60]

        raw = (
            await authed_client.get(f"/api/events/{uid}/raw", params={"calendar_id": cal_id})
        ).json()["ics"]
        assert "BEGIN:VALARM" in raw
        assert "TRIGGER:-PT1H" in raw or "TRIGGER:-PT60M" in raw

        # Read via GET /api/events
        ev_list = (
            await authed_client.get(
                "/api/events",
                params={"start": "2027-02-10T00:00:00-06:00", "end": "2027-02-10T23:59:59-06:00"},
            )
        ).json()
        matched = [e for e in ev_list if e["uid"] == uid]
        assert len(matched) == 1
        assert matched[0]["reminder_minutes"] == [0, 15, 60]

        # Update title only -> alarms preserved
        await authed_client.patch(
            f"/api/events/{uid}",
            json={"calendar_id": cal_id, "title": f"Alarm Event Renamed {suffix}"},
        )
        ev_after_title = (
            await authed_client.get(
                "/api/events",
                params={"start": "2027-02-10T00:00:00-06:00", "end": "2027-02-10T23:59:59-06:00"},
            )
        ).json()
        assert [e for e in ev_after_title if e["uid"] == uid][0]["reminder_minutes"] == [0, 15, 60]

        # Replace & clear alarms
        await authed_client.patch(
            f"/api/events/{uid}",
            json={"calendar_id": cal_id, "reminder_minutes": [30]},
        )
        ev_after_rep = (
            await authed_client.get(
                "/api/events",
                params={"start": "2027-02-10T00:00:00-06:00", "end": "2027-02-10T23:59:59-06:00"},
            )
        ).json()
        assert [e for e in ev_after_rep if e["uid"] == uid][0]["reminder_minutes"] == [30]

        await authed_client.patch(
            f"/api/events/{uid}",
            json={"calendar_id": cal_id, "reminder_minutes": []},
        )
        ev_after_clr = (
            await authed_client.get(
                "/api/events",
                params={"start": "2027-02-10T00:00:00-06:00", "end": "2027-02-10T23:59:59-06:00"},
            )
        ).json()
        assert [e for e in ev_after_clr if e["uid"] == uid][0]["reminder_minutes"] == []

        # 3. Vikunja native task reminders (relative-to-due + absolute)
        r_task = await authed_client.post(
            "/api/tasks",
            json={
                "title": f"Reminder Task {suffix}",
                "due_date": "2027-02-15T17:00:00Z",
                "reminders": [
                    {"relative_period": -3600, "relative_to": "due_date"},
                    {"reminder": "2027-02-15T14:30:00Z", "relative_period": 0},
                ],
            },
        )
        assert r_task.status_code == 201, r_task.text
        task = r_task.json()
        task_id = task["id"]
        assert len(task["reminders"]) == 2, f"Unexpected reminders from create: {task['reminders']}"

        # Verify persisted via GET /api/tasks & relative reminder computed to 16:00:00Z
        tasks = (await authed_client.get("/api/tasks", params={"include_done": "true"})).json()
        fetched = next(t for t in tasks if t["id"] == task_id)
        assert len(fetched["reminders"]) == 2, (
            f"Unexpected fetched reminders: {fetched['reminders']}"
        )
        rel_rems = [r for r in fetched["reminders"] if r["relative_to"] == "due_date"]
        assert len(rel_rems) == 1
        assert rel_rems[0]["relative_period"] == -3600
        assert rel_rems[0]["reminder"] and "16:00:00" in rel_rems[0]["reminder"]

        # Clear reminders via PATCH
        r_clr = await authed_client.patch(f"/api/tasks/{task_id}", json={"reminders": []})
        assert r_clr.status_code == 200, r_clr.text
        assert r_clr.json()["reminders"] == []
    finally:
        if uid:
            await authed_client.delete(f"/api/events/{uid}", params={"calendar_id": cal_id})
        if task_id:
            await authed_client.delete(f"/api/tasks/{task_id}")


async def test_live_all_new_mcp_tools_end_to_end(temp_db_path):
    os.environ["CADENCE_DB_PATH"] = temp_db_path
    os.environ["CADENCE_AUTH_BYPASS"] = "false"
    from cadence.config import get_settings

    get_settings.cache_clear()
    from cadence.main import create_app

    app = create_app()
    token = os.environ["CADENCE_MCP_TOKEN"]
    suffix = uuid.uuid4().hex[:6]
    project_id = None
    label_id = None
    task_id = None
    child_task_id = None
    overdue_task_id = None
    event_uid = None
    imported_uid = f"mcp-imp-{suffix}@cadence"
    cal_id = None

    transport = ASGITransport(app=app)
    async with app.router.lifespan_context(app):
        # Register a fake external subscription ID to test MCP read-only guard
        app.state.db.create_external_calendar(
            radicale_calendar_id=f"ext-guard-{suffix}",
            name="Guard Sub",
            url="https://example.com/feed.ics",
            color_hex="#5B8DEF",
            refresh_minutes=60,
        )
        async with AsyncClient(transport=transport, base_url="http://testserver") as client:
            try:
                # Guard blocks writes to subscribed calendar
                await _call_tool(
                    client,
                    token,
                    "create_event",
                    {
                        "title": "Blocked",
                        "start_datetime": "2027-03-01T10:00:00-06:00",
                        "end_datetime": "2027-03-01T11:00:00-06:00",
                        "calendar_id": f"ext-guard-{suffix}",
                    },
                    expect_error=True,
                )

                # Project CRUD + Kanban buckets
                proj = await _call_tool(
                    client, token, "create_project", {"title": f"MCP Proj {suffix}"}
                )
                project_id = proj["id"]
                proj_upd = await _call_tool(
                    client,
                    token,
                    "update_project",
                    {
                        "project_id": project_id,
                        "title": f"MCP Proj2 {suffix}",
                        "hex_color": "#2EA89E",
                    },
                )
                assert proj_upd["title"] == f"MCP Proj2 {suffix}"

                new_bucket = await _call_tool(
                    client,
                    token,
                    "create_project_bucket",
                    {"project_id": project_id, "title": "QA"},
                )
                kb = await _call_tool(
                    client, token, "list_kanban_buckets", {"project_id": project_id}
                )
                assert any(b["id"] == new_bucket["id"] for b in kb["buckets"])

                # Label CRUD
                lbl = await _call_tool(
                    client,
                    token,
                    "create_label",
                    {"title": f"mcp-{suffix}", "hex_color": "#D99A3B"},
                )
                label_id = lbl["id"]
                lbl_upd = await _call_tool(
                    client,
                    token,
                    "update_label",
                    {"label_id": label_id, "title": f"mcp2-{suffix}"},
                )
                assert lbl_upd["title"] == f"mcp2-{suffix}"

                # Task create/get/update with hex_color, label_ids, bucket_id, reminders
                t1 = await _call_tool(
                    client,
                    token,
                    "create_task",
                    {
                        "title": f"MCP Parent {suffix}",
                        "project_id": project_id,
                        "hex_color": "#56A36E",
                        "label_ids": [label_id],
                        "due_date": "2027-03-05T15:00:00Z",
                        "reminders": [{"relative_period": -1800, "relative_to": "due_date"}],
                    },
                )
                task_id = t1["id"]
                assert t1["hex_color"] == "#56A36E"
                assert any(li["id"] == label_id for li in t1["label_items"])
                assert len(t1["reminders"]) == 1

                fetched = await _call_tool(client, token, "get_task", {"task_id": task_id})
                assert fetched["id"] == task_id

                t1_upd = await _call_tool(
                    client,
                    token,
                    "update_task",
                    {
                        "task_id": task_id,
                        "hex_color": "#9A6FD6",
                        "bucket_id": new_bucket["id"],
                    },
                )
                assert t1_upd["hex_color"] == "#9A6FD6"

                kb_after = await _call_tool(
                    client, token, "list_kanban_buckets", {"project_id": project_id}
                )
                assert task_id in kb_after["kanban_map"].get(str(new_bucket["id"]), [])

                # set_task_parent
                t2 = await _call_tool(
                    client,
                    token,
                    "create_task",
                    {"title": f"MCP Child {suffix}", "project_id": project_id},
                )
                child_task_id = t2["id"]
                nested = await _call_tool(
                    client,
                    token,
                    "set_task_parent",
                    {"task_id": child_task_id, "parent_task_id": task_id},
                )
                assert nested["parent_task_id"] == task_id

                # Events + reminder_minutes + list_events + links + complete_event
                ev = await _call_tool(
                    client,
                    token,
                    "create_event",
                    {
                        "title": f"MCP Ev {suffix}",
                        "start_datetime": "2027-03-05T10:00:00-06:00",
                        "end_datetime": "2027-03-05T11:00:00-06:00",
                        "reminder_minutes": [15, 45],
                    },
                )
                event_uid, cal_id = ev["uid"], ev["calendar_id"]
                assert ev["reminder_minutes"] == [15, 45]

                await _call_tool(
                    client,
                    token,
                    "update_event",
                    {
                        "event_uid": event_uid,
                        "calendar_id": cal_id,
                        "reminder_minutes": [20],
                    },
                )
                ev_list = await _call_tool(
                    client,
                    token,
                    "list_events",
                    {
                        "start_date": "2027-03-05T00:00:00-06:00",
                        "end_date": "2027-03-05T23:59:59-06:00",
                    },
                )
                assert any(e["uid"] == event_uid and e["reminder_minutes"] == [20] for e in ev_list)

                link = await _call_tool(
                    client,
                    token,
                    "link_task_to_event",
                    {"task_id": task_id, "event_uid": event_uid, "calendar_id": cal_id},
                )
                links = await _call_tool(
                    client, token, "list_links", {"task_id": task_id}
                )
                assert any(lk["id"] == link["id"] for lk in links)

                comp = await _call_tool(
                    client, token, "complete_event", {"event_uid": event_uid, "done": True}
                )
                assert comp["updated_task_count"] == 1
                done_task = await _call_tool(client, token, "get_task", {"task_id": task_id})
                assert done_task["done"] is True

                # search & daily_briefing
                srch = await _call_tool(
                    client,
                    token,
                    "search",
                    {
                        "query": suffix,
                        "include_done": True,
                        "start_date": "2027-03-01",
                        "end_date": "2027-03-10",
                    },
                )
                assert any(t["id"] == task_id for t in srch["tasks"])
                assert any(e["uid"] == event_uid for e in srch["events"])
                assert any(p["id"] == project_id for p in srch["projects"])

                brief = await _call_tool(
                    client, token, "daily_briefing", {"date_str": "2027-03-05"}
                )
                assert brief["date"] == "2027-03-05"
                assert any(e["uid"] == event_uid for e in brief["events"])

                # reschedule_overdue_tasks
                ov = await _call_tool(
                    client,
                    token,
                    "create_task",
                    {
                        "title": f"Overdue {suffix}",
                        "project_id": project_id,
                        "due_date": "2020-01-01T12:00:00Z",
                    },
                )
                overdue_task_id = ov["id"]
                resc = await _call_tool(
                    client,
                    token,
                    "reschedule_overdue_tasks",
                    {"target_date": "2027-03-06", "task_ids": [overdue_task_id]},
                )
                assert resc["rescheduled_count"] == 1
                assert "2027-03-06" in resc["tasks"][0]["due_date"]

                # get_settings, list_external_calendars, force_sync, import_ics
                st = await _call_tool(client, token, "get_settings", {})
                assert "timezone" in st and "working_hours_start" in st

                ext_cals = await _call_tool(client, token, "list_external_calendars", {})
                assert any(c["radicale_calendar_id"] == f"ext-guard-{suffix}" for c in ext_cals)

                fs = await _call_tool(client, token, "force_sync", {})
                assert fs["calendars_refreshed"] >= 1

                ics = (
                    "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\n"
                    f"BEGIN:VEVENT\r\nUID:{imported_uid}\r\n"
                    "DTSTAMP:20261231T120000Z\r\n"
                    "DTSTART:20270307T150000Z\r\nDTEND:20270307T160000Z\r\n"
                    f"SUMMARY:Imported {suffix}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
                )
                imp = await _call_tool(
                    client,
                    token,
                    "import_ics",
                    {"calendar_id": cal_id, "ics_text": ics, "mode": "upsert"},
                )
                assert imp["imported"] == 1

                # Delete label + project via MCP
                dl = await _call_tool(client, token, "delete_label", {"label_id": label_id})
                assert dl["deleted"] is True
                label_id = None
            finally:
                if event_uid and cal_id:
                    await _call_tool(
                        client,
                        token,
                        "delete_event",
                        {"event_uid": event_uid, "calendar_id": cal_id},
                    )
                if cal_id:
                    await _call_tool(
                        client,
                        token,
                        "delete_event",
                        {"event_uid": imported_uid, "calendar_id": cal_id},
                    )
                for tid in (child_task_id, task_id, overdue_task_id):
                    if tid:
                        await _call_tool(client, token, "delete_task", {"task_id": tid})
                if label_id:
                    await _call_tool(client, token, "delete_label", {"label_id": label_id})
                if project_id:
                    dp = await _call_tool(
                        client, token, "delete_project", {"project_id": project_id}
                    )
                    assert dp["deleted"] is True
    get_settings.cache_clear()
