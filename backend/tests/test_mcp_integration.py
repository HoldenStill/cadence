"""Milestone 3 live integration tests for the stateless Streamable HTTP /mcp endpoint."""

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
    # Handle SSE stream response if returned
    for line in resp.text.splitlines():
        if line.startswith("data:"):
            data = line[5:].strip()
            if data:
                return json.loads(data)
    raise AssertionError(f"Could not parse MCP response ({ct}): {resp.text[:300]}")


async def _mcp_call(
    client: AsyncClient,
    token: str,
    method: str,
    params: dict[str, Any] | None = None,
    req_id: int = 1,
) -> dict[str, Any]:
    payload: dict[str, Any] = {"jsonrpc": "2.0", "id": req_id, "method": method}
    if params is not None:
        payload["params"] = params
    resp = await client.post(
        "/mcp/",
        headers={**MCP_HEADERS, "Authorization": f"Bearer {token}"},
        json=payload,
    )
    assert resp.status_code == 200, f"MCP {method} failed ({resp.status_code}): {resp.text}"
    body = _parse_mcp_response(resp)
    assert "error" not in body, f"MCP {method} returned JSON-RPC error: {body}"
    return body["result"]


async def _call_tool(
    client: AsyncClient,
    token: str,
    name: str,
    arguments: dict[str, Any],
    req_id: int = 1,
) -> Any:
    res = await _mcp_call(
        client,
        token,
        "tools/call",
        {"name": name, "arguments": arguments},
        req_id=req_id,
    )
    if res.get("structuredContent") is not None:
        sc = res["structuredContent"]
        # FastMCP wraps non-dict return values under "result"
        if isinstance(sc, dict) and list(sc.keys()) == ["result"]:
            return sc["result"]
        return sc
    content = res.get("content", [])
    assert content and content[0].get("type") == "text", f"Unexpected tool output: {res}"
    return json.loads(content[0]["text"])


async def test_mcp_bearer_auth_enforced_even_with_ui_bypass(temp_db_path):
    os.environ["CADENCE_DB_PATH"] = temp_db_path
    os.environ["CADENCE_AUTH_BYPASS"] = "true"
    from cadence.config import get_settings

    get_settings.cache_clear()
    from cadence.main import create_app

    app = create_app()
    async with app.router.lifespan_context(app):
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://testserver") as client:
            # Missing token -> 401
            r_missing = await client.post(
                "/mcp/",
                headers=MCP_HEADERS,
                json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
            )
            assert r_missing.status_code == 401

            # Wrong token -> 401
            r_bad = await client.post(
                "/mcp/",
                headers={**MCP_HEADERS, "Authorization": "Bearer wrong-token"},
                json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
            )
            assert r_bad.status_code == 401
    os.environ["CADENCE_AUTH_BYPASS"] = "false"
    get_settings.cache_clear()


async def test_mcp_tools_list_and_full_e2e_agent_sequence(temp_db_path):
    os.environ["CADENCE_DB_PATH"] = temp_db_path
    os.environ["CADENCE_AUTH_BYPASS"] = "false"
    from cadence.config import get_settings

    get_settings.cache_clear()
    from cadence.main import create_app

    app = create_app()
    token = os.environ["CADENCE_MCP_TOKEN"]
    transport = ASGITransport(app=app)
    async with app.router.lifespan_context(app):
        async with AsyncClient(transport=transport, base_url="http://testserver") as client:
            await _run_e2e_agent_sequence(client, token)
    get_settings.cache_clear()


async def _run_e2e_agent_sequence(client: AsyncClient, token: str) -> None:
    if True:
        # 1. Initialize handshake (optional in stateless, verifies protocol compatibility)
        init_res = await _mcp_call(
            client,
            token,
            "initialize",
            {
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": {"name": "cadence-test", "version": "1.0"},
            },
            req_id=1,
        )
        assert "serverInfo" in init_res

        # 2. tools/list returns exactly 12 tools with valid JSON schemas
        list_res = await _mcp_call(client, token, "tools/list", req_id=2)
        tools = list_res["tools"]
        assert 8 <= len(tools) <= 12, f"Expected 8-12 tools, got {len(tools)}"
        assert len(tools) == 12
        for t in tools:
            assert t.get("name")
            assert t.get("description")
            assert isinstance(t.get("inputSchema"), dict)
            assert t["inputSchema"].get("type") == "object"

        # 3. Full E2E agent sequence
        task_title = f"MCP Agent Task {uuid.uuid4().hex[:6]}"
        created_task = await _call_tool(
            client, token, "create_task", {"title": task_title, "priority": 2}, req_id=3
        )
        task_id = created_task["id"]
        event_uid = None
        cal_id = None
        try:
            slots = await _call_tool(
                client,
                token,
                "find_free_slots",
                {
                    "date": "2026-12-28",
                    "duration_minutes": 60,
                    "working_hours_start": "09:00",
                    "working_hours_end": "17:00",
                },
                req_id=4,
            )
            assert len(slots) >= 1

            scheduled = await _call_tool(
                client,
                token,
                "schedule_task",
                {
                    "task_id": task_id,
                    "start_datetime": slots[0]["start"],
                    "duration_minutes": 60,
                    "color_hex": "#56A36E",
                },
                req_id=5,
            )
            event_uid = scheduled["event"]["uid"]
            cal_id = scheduled["event"]["calendar_id"]

            overview = await _call_tool(
                client,
                token,
                "get_schedule_overview",
                {
                    "start_date": "2026-12-28T00:00:00-06:00",
                    "end_date": "2026-12-28T23:59:59-06:00",
                },
                req_id=6,
            )
            assert any(t["id"] == task_id for t in overview["tasks"])
            matching_events = [e for e in overview["events"] if e["uid"] == event_uid]
            assert len(matching_events) == 1
            assert matching_events[0]["linked_tasks"][0]["task_id"] == task_id
            assert matching_events[0]["completion_state"] == "open"

            # Complete task -> event overview reflects all_done
            await _call_tool(
                client, token, "complete_task", {"task_id": task_id, "done": True}, req_id=7
            )
            overview_after = await _call_tool(
                client,
                token,
                "get_schedule_overview",
                {
                    "start_date": "2026-12-28T00:00:00-06:00",
                    "end_date": "2026-12-28T23:59:59-06:00",
                    "include_done_tasks": True,
                },
                req_id=8,
            )
            ev_after = [e for e in overview_after["events"] if e["uid"] == event_uid][0]
            assert ev_after["completion_state"] == "all_done"

            # Cleanup event + linked task via delete_event
            del_res = await _call_tool(
                client,
                token,
                "delete_event",
                {
                    "event_uid": event_uid,
                    "calendar_id": cal_id,
                    "delete_linked_tasks": True,
                },
                req_id=9,
            )
            assert del_res["deleted_resource"] is True
            assert del_res["linked_tasks_deleted"] == 1
            event_uid = None
        finally:
            if event_uid:
                await _call_tool(
                    client,
                    token,
                    "delete_event",
                    {
                        "event_uid": event_uid,
                        "calendar_id": cal_id,
                        "delete_linked_tasks": True,
                    },
                    req_id=99,
                )
