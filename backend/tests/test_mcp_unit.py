"""Offline unit tests for MCP tool registration, schemas, and read-only guards."""

from __future__ import annotations

import pytest

from cadence.db import OverlayDB
from cadence.mcp_server import _guard_writable_calendar, build_mcp_server


class _FakeCalDAV:
    def is_subscription_calendar(self, calendar_id: str | None) -> bool:
        return bool(calendar_id and calendar_id.startswith("ext-"))


async def test_mcp_registers_expected_42_tools(tmp_path):
    db = OverlayDB(str(tmp_path / "mcp_test.db"))
    mcp = build_mcp_server(sync=None, caldav=_FakeCalDAV(), vikunja=None, db=db)  # type: ignore[arg-type]
    tools = await mcp.list_tools()
    names = {t.name for t in tools}
    assert len(names) == 42

    expected_new = {
        "get_task",
        "set_task_parent",
        "complete_event",
        "list_links",
        "update_project",
        "delete_project",
        "create_label",
        "update_label",
        "delete_label",
        "list_kanban_buckets",
        "create_project_bucket",
        "get_settings",
        "list_external_calendars",
        "sync_external_calendar",
        "force_sync",
        "import_ics",
        "list_events",
        "search",
        "daily_briefing",
        "reschedule_overdue_tasks",
    }
    assert expected_new.issubset(names)

    # Confirm excluded items are NOT exposed
    forbidden = {
        "get_cache_stats",
        "list_share_feeds",
        "create_share_feed",
        "update_settings",
        "create_external_calendar",
        "delete_external_calendar",
        "get_raw_ics",
    }
    assert names.isdisjoint(forbidden)

    # Confirm partial tool schema fixes
    by_name = {t.name: t for t in tools}
    assert "hex_color" in by_name["create_task"].parameters["properties"]
    assert "label_ids" in by_name["create_task"].parameters["properties"]
    assert "reminders" in by_name["create_task"].parameters["properties"]
    assert "hex_color" in by_name["update_task"].parameters["properties"]
    assert "bucket_id" in by_name["update_task"].parameters["properties"]
    assert "reminders" in by_name["update_task"].parameters["properties"]
    assert "reminder_minutes" in by_name["create_event"].parameters["properties"]
    assert "reminder_minutes" in by_name["update_event"].parameters["properties"]


def test_guard_writable_calendar_blocks_subscriptions():
    caldav = _FakeCalDAV()
    _guard_writable_calendar(caldav, None, "primary")  # type: ignore[arg-type]
    with pytest.raises(PermissionError, match="read-only subscription"):
        _guard_writable_calendar(caldav, "ext-holidays")  # type: ignore[arg-type]
