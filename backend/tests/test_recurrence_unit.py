"""Unit tests for RFC 5545 recurrence expansion, DST, and all/single/following edits/deletes."""

from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

from cadence.recurrence import (
    build_ics_event,
    delete_ics_event,
    expand_calendar_events,
    update_ics_event,
)

TZ = "America/Chicago"
CHI = ZoneInfo(TZ)


def test_weekly_byday_with_exdate():
    _, raw = build_ics_event(
        title="Standup",
        start=datetime(2026, 3, 2, 9, 0, tzinfo=CHI),  # Monday
        end=datetime(2026, 3, 2, 9, 30, tzinfo=CHI),
        timezone=TZ,
        rrule="FREQ=WEEKLY;BYDAY=MO,WE,FR;COUNT=6",
    )
    # Exclude Wednesday Mar 4
    excluded = delete_ics_event(
        raw,
        scope="single",
        occurrence_start=datetime(2026, 3, 4, 9, 0, tzinfo=CHI),
    )
    assert excluded is not None
    items = expand_calendar_events(
        [excluded],
        datetime(2026, 3, 1, 0, 0, tzinfo=CHI),
        datetime(2026, 3, 31, 23, 59, tzinfo=CHI),
        TZ,
    )
    dates = [it["start"][:10] for it in items]
    assert dates == ["2026-03-02", "2026-03-06", "2026-03-09", "2026-03-11", "2026-03-13"]


def test_dst_spring_forward_and_fall_back_wall_clock_preserved():
    # US DST 2026: spring-forward Mar 8, fall-back Nov 1
    _, spring_raw = build_ics_event(
        title="Morning Check-in",
        start=datetime(2026, 3, 7, 9, 0, tzinfo=CHI),
        end=datetime(2026, 3, 7, 9, 30, tzinfo=CHI),
        timezone=TZ,
        rrule="FREQ=DAILY;COUNT=4",
    )
    spring_items = expand_calendar_events(
        [spring_raw],
        datetime(2026, 3, 6, 0, 0, tzinfo=CHI),
        datetime(2026, 3, 12, 23, 59, tzinfo=CHI),
        TZ,
    )
    assert len(spring_items) == 4
    # Wall-clock hour must stay 09:00 across CST (-06:00) -> CDT (-05:00)
    assert [it["start"][11:16] for it in spring_items] == ["09:00", "09:00", "09:00", "09:00"]
    assert spring_items[0]["start"].endswith("-06:00")
    assert spring_items[2]["start"].endswith("-05:00")

    _, fall_raw = build_ics_event(
        title="Evening Review",
        start=datetime(2026, 10, 31, 18, 0, tzinfo=CHI),
        end=datetime(2026, 10, 31, 18, 30, tzinfo=CHI),
        timezone=TZ,
        rrule="FREQ=DAILY;COUNT=4",
    )
    fall_items = expand_calendar_events(
        [fall_raw],
        datetime(2026, 10, 30, 0, 0, tzinfo=CHI),
        datetime(2026, 11, 5, 23, 59, tzinfo=CHI),
        TZ,
    )
    assert len(fall_items) == 4
    assert [it["start"][11:16] for it in fall_items] == ["18:00", "18:00", "18:00", "18:00"]
    assert fall_items[0]["start"].endswith("-05:00")
    assert fall_items[2]["start"].endswith("-06:00")


def test_single_occurrence_override_edit():
    _, raw = build_ics_event(
        title="Sync",
        start=datetime(2026, 5, 4, 10, 0, tzinfo=CHI),
        end=datetime(2026, 5, 4, 11, 0, tzinfo=CHI),
        timezone=TZ,
        rrule="FREQ=DAILY;COUNT=3",
    )
    updated, new_uid, new_ics = update_ics_event(
        raw,
        scope="single",
        occurrence_start=datetime(2026, 5, 5, 10, 0, tzinfo=CHI),
        title="Special Sync",
        start=datetime(2026, 5, 5, 14, 0, tzinfo=CHI),
        end=datetime(2026, 5, 5, 15, 0, tzinfo=CHI),
        timezone=TZ,
    )
    assert new_uid is None and new_ics is None
    items = expand_calendar_events(
        [updated],
        datetime(2026, 5, 3, 0, 0, tzinfo=CHI),
        datetime(2026, 5, 8, 23, 59, tzinfo=CHI),
        TZ,
    )
    assert len(items) == 3
    by_day = {it["start"][:10]: it for it in items}
    assert by_day["2026-05-04"]["title"] == "Sync"
    assert by_day["2026-05-05"]["title"] == "Special Sync"
    assert by_day["2026-05-05"]["start"][11:16] == "14:00"
    assert by_day["2026-05-05"]["is_exception"] is True
    assert by_day["2026-05-06"]["title"] == "Sync"


def test_following_occurrence_split_edit_and_delete():
    _, raw = build_ics_event(
        title="Weekly Plan",
        start=datetime(2026, 6, 1, 9, 0, tzinfo=CHI),
        end=datetime(2026, 6, 1, 10, 0, tzinfo=CHI),
        timezone=TZ,
        rrule="FREQ=WEEKLY;COUNT=4",
    )
    # Edit starting from week 3 (Jun 15)
    orig_trunc, new_uid, new_ics = update_ics_event(
        raw,
        scope="following",
        occurrence_start=datetime(2026, 6, 15, 9, 0, tzinfo=CHI),
        title="New Weekly Plan",
        start=datetime(2026, 6, 15, 11, 0, tzinfo=CHI),
        end=datetime(2026, 6, 15, 12, 0, tzinfo=CHI),
        timezone=TZ,
    )
    assert new_uid is not None and new_ics is not None
    items = expand_calendar_events(
        [orig_trunc, new_ics],
        datetime(2026, 5, 31, 0, 0, tzinfo=CHI),
        datetime(2026, 7, 15, 23, 59, tzinfo=CHI),
        TZ,
    )
    old_ones = [i for i in items if i["title"] == "Weekly Plan"]
    new_ones = [i for i in items if i["title"] == "New Weekly Plan"]
    assert [i["start"][:10] for i in old_ones] == ["2026-06-01", "2026-06-08"]
    assert new_ones[0]["start"][:10] == "2026-06-15"
    assert new_ones[0]["start"][11:16] == "11:00"

    # Delete this and following from Jun 8 on the original series
    del_trunc = delete_ics_event(
        raw,
        scope="following",
        occurrence_start=datetime(2026, 6, 8, 9, 0, tzinfo=CHI),
    )
    assert del_trunc is not None
    after_del = expand_calendar_events(
        [del_trunc],
        datetime(2026, 5, 31, 0, 0, tzinfo=CHI),
        datetime(2026, 7, 15, 23, 59, tzinfo=CHI),
        TZ,
    )
    assert [i["start"][:10] for i in after_del] == ["2026-06-01"]
