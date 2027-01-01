"""Unit tests for event VALARM reminders and Vikunja task reminder mapping."""

from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from cadence.recurrence import (
    build_ics_event,
    expand_calendar_events,
    normalize_reminder_minutes,
    update_ics_event,
)
from cadence.vikunja_client import _format_reminders_for_vikunja, _map_reminders


def test_normalize_reminder_minutes_sorts_dedupes_and_validates():
    assert normalize_reminder_minutes([60, 15, 60, 0, 1440]) == [0, 15, 60, 1440]
    assert normalize_reminder_minutes([]) == []
    assert normalize_reminder_minutes(None) == []
    with pytest.raises(ValueError, match="between 0 and 40320"):
        normalize_reminder_minutes([-5])
    with pytest.raises(ValueError, match="between 0 and 40320"):
        normalize_reminder_minutes([50000])


def test_valarm_roundtrip_and_update_behavior():
    tz = ZoneInfo("America/Chicago")
    start = datetime(2026, 6, 10, 10, 0, tzinfo=tz)
    end = datetime(2026, 6, 10, 11, 0, tzinfo=tz)
    _, raw = build_ics_event(
        title="Drum lesson",
        start=start,
        end=end,
        timezone="America/Chicago",
        reminder_minutes=[60, 15, 0, 15],
    )
    assert "VALARM" in raw

    expanded = expand_calendar_events(
        [raw],
        datetime(2026, 6, 9, 0, 0, tzinfo=tz),
        datetime(2026, 6, 12, 0, 0, tzinfo=tz),
        "America/Chicago",
    )
    assert len(expanded) == 1
    assert expanded[0]["reminder_minutes"] == [0, 15, 60]

    # Updating unrelated field with reminder_minutes=None preserves VALARMs
    updated_keep, _, _ = update_ics_event(raw, scope="all", title="Drum lesson (renamed)")
    exp_keep = expand_calendar_events(
        [updated_keep],
        datetime(2026, 6, 9, 0, 0, tzinfo=tz),
        datetime(2026, 6, 12, 0, 0, tzinfo=tz),
        "America/Chicago",
    )
    assert exp_keep[0]["reminder_minutes"] == [0, 15, 60]

    # Replacing alarms with [30]
    updated_replace, _, _ = update_ics_event(raw, scope="all", reminder_minutes=[30])
    exp_replace = expand_calendar_events(
        [updated_replace],
        datetime(2026, 6, 9, 0, 0, tzinfo=tz),
        datetime(2026, 6, 12, 0, 0, tzinfo=tz),
        "America/Chicago",
    )
    assert exp_replace[0]["reminder_minutes"] == [30]

    # Clearing alarms with []
    updated_clear, _, _ = update_ics_event(updated_replace, scope="all", reminder_minutes=[])
    exp_clear = expand_calendar_events(
        [updated_clear],
        datetime(2026, 6, 9, 0, 0, tzinfo=tz),
        datetime(2026, 6, 12, 0, 0, tzinfo=tz),
        "America/Chicago",
    )
    assert exp_clear[0]["reminder_minutes"] == []


def test_following_split_preserves_valarms():
    tz = ZoneInfo("America/Chicago")
    start = datetime(2026, 6, 1, 9, 0, tzinfo=tz)
    end = datetime(2026, 6, 1, 10, 0, tzinfo=tz)
    _, raw = build_ics_event(
        title="Weekly standup",
        start=start,
        end=end,
        timezone="America/Chicago",
        rrule="FREQ=WEEKLY;BYDAY=MO",
        reminder_minutes=[10, 30],
    )
    _, _, new_ics = update_ics_event(
        raw,
        scope="following",
        occurrence_start=datetime(2026, 6, 8, 9, 0, tzinfo=tz),
        title="Weekly standup v2",
    )
    assert new_ics is not None
    expanded = expand_calendar_events(
        [new_ics],
        datetime(2026, 6, 7, 0, 0, tzinfo=tz),
        datetime(2026, 6, 10, 0, 0, tzinfo=tz),
        "America/Chicago",
    )
    assert len(expanded) == 1
    assert expanded[0]["reminder_minutes"] == [10, 30]


def test_vikunja_reminder_mapping_and_formatting():
    raw = [
        {
            "reminder": "2026-06-15T16:00:00Z",
            "relative_period": -3600,
            "relative_to": "due_date",
        },
        {
            "reminder": "2026-06-14T14:30:00Z",
            "relative_period": 0,
            "relative_to": "",
        },
        {
            "reminder": "0001-01-01T00:00:00Z",
            "relative_period": 0,
            "relative_to": "",
        },
    ]
    mapped = _map_reminders(raw)
    assert mapped == [
        {
            "reminder": "2026-06-15T16:00:00Z",
            "relative_period": -3600,
            "relative_to": "due_date",
        },
        {
            "reminder": "2026-06-14T14:30:00Z",
            "relative_period": 0,
            "relative_to": None,
        },
    ]
    formatted = _format_reminders_for_vikunja(mapped)
    assert formatted == [
        {"relative_period": -3600, "relative_to": "due_date"},
        {"reminder": "2026-06-14T14:30:00Z", "relative_period": 0},
    ]
