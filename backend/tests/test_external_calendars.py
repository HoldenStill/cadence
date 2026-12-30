"""Unit tests for external .ics subscription diff-sync and one-time import."""

from __future__ import annotations

import pytest
from icalendar import Calendar

from cadence.db import OverlayDB
from cadence.external_calendars import (
    ExternalCalendarService,
    import_ics_into_calendar,
    normalize_feed_url,
    parse_ics_vevents,
    sanitize_uid_for_storage,
)


class FakeCalDAV:
    def __init__(self, db: OverlayDB) -> None:
        self.db = db
        self.calendars: dict[str, dict] = {
            "personal": {
                "id": "personal",
                "url": "http://radicale/primary/personal/",
                "name": "Personal",
                "color_hex": "#5B8DEF",
                "read_only": False,
                "source": "native",
            }
        }
        self.events: dict[str, dict[str, str]] = {"personal": {}}
        self.invalidations: list[str] = []

    async def list_calendars(self, force_refresh: bool = False) -> list[dict]:
        ext_ids = self.db.list_external_calendar_ids()
        out = []
        for cid, info in self.calendars.items():
            is_ext = cid in ext_ids
            out.append(
                {
                    **info,
                    "read_only": is_ext,
                    "source": "subscription" if is_ext else "native",
                }
            )
        return out

    async def create_calendar(self, name: str, color_hex: str = "#5B8DEF", slug: str | None = None):
        cid = slug or name.lower().replace(" ", "-")
        self.calendars[cid] = {
            "id": cid,
            "url": f"http://radicale/primary/{cid}/",
            "name": name,
            "color_hex": color_hex,
            "read_only": False,
            "source": "native",
        }
        self.events[cid] = {}
        return self.calendars[cid]

    async def update_calendar(self, calendar_id: str, name=None, color_hex=None):
        if name:
            self.calendars[calendar_id]["name"] = name
        if color_hex:
            self.calendars[calendar_id]["color_hex"] = color_hex
        return self.calendars[calendar_id]

    async def delete_calendar(self, calendar_id: str) -> bool:
        self.calendars.pop(calendar_id, None)
        self.events.pop(calendar_id, None)
        return True

    async def put_raw_ics(
        self, calendar_id: str, uid: str, ics_text: str, *, invalidate_cache: bool = True
    ) -> None:
        self.events.setdefault(calendar_id, {})[uid] = ics_text
        if invalidate_cache:
            self.invalidations.append(calendar_id)

    async def delete_raw_ics(
        self, calendar_id: str, uid: str, *, invalidate_cache: bool = True
    ) -> None:
        self.events.get(calendar_id, {}).pop(uid, None)
        if invalidate_cache:
            self.invalidations.append(calendar_id)

    async def invalidate_calendar_cache(self, calendar_id: str) -> None:
        self.invalidations.append(calendar_id)

    async def get_existing_uids(self, calendar_id: str) -> set[str]:
        return set(self.events.get(calendar_id, {}).keys())


SAMPLE_ICS = b"""BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Test//Test//EN
BEGIN:VTIMEZONE
TZID:America/Chicago
BEGIN:STANDARD
DTSTART:20251102T020000
TZOFFSETFROM:-0500
TZOFFSETTO:-0600
TZNAME:CST
END:STANDARD
END:VTIMEZONE
BEGIN:VEVENT
UID:evt-1@example.com
DTSTART;TZID=America/Chicago:20261230T090000
DTEND;TZID=America/Chicago:20261230T100000
SUMMARY:Standup
RRULE:FREQ=DAILY;COUNT=3
END:VEVENT
BEGIN:VEVENT
UID:evt-1@example.com
RECURRENCE-ID;TZID=America/Chicago:20261231T090000
DTSTART;TZID=America/Chicago:20261231T110000
DTEND;TZID=America/Chicago:20261231T120000
SUMMARY:Standup (moved)
END:VEVENT
BEGIN:VEVENT
UID:evt-2@example.com
DTSTART:20270101T150000Z
DTEND:20270101T160000Z
SUMMARY:New Year Coffee
END:VEVENT
END:VCALENDAR
"""


def test_normalize_feed_url():
    assert normalize_feed_url("webcal://example.com/cal.ics") == "https://example.com/cal.ics"
    assert normalize_feed_url("webcals://example.com/a.ics") == "https://example.com/a.ics"
    assert normalize_feed_url("http://192.168.1.50:5232/feed.ics") == "http://192.168.1.50:5232/feed.ics"
    with pytest.raises(ValueError):
        normalize_feed_url("file:///etc/passwd")
    with pytest.raises(ValueError):
        normalize_feed_url("")


def test_parse_groups_recurrence_and_preserves_vtimezone():
    items, errors = parse_ics_vevents(SAMPLE_ICS)
    assert not errors
    assert len(items) == 2
    uid1, text1 = items[0]
    assert uid1 == "evt-1@example.com"
    cal = Calendar.from_ical(text1)
    assert len(list(cal.walk("VTIMEZONE"))) == 1
    assert len(list(cal.walk("VEVENT"))) == 2
    assert sanitize_uid_for_storage("../evil/../../path").startswith("ext-")


@pytest.mark.asyncio
async def test_subscription_diff_sync_and_delete(tmp_path, monkeypatch):
    db = OverlayDB(tmp_path / "test.db")
    caldav = FakeCalDAV(db)
    svc = ExternalCalendarService(db, caldav)

    feed_state = {"code": 200, "body": SAMPLE_ICS, "etag": '"v1"'}

    async def fake_fetch(url, *, etag=None, last_modified=None):
        if etag == feed_state["etag"]:
            return 304, b"", etag, None
        return feed_state["code"], feed_state["body"], feed_state["etag"], None

    monkeypatch.setattr("cadence.external_calendars.fetch_ics_url", fake_fetch)

    res1 = await svc.create_subscription(name="Team Feed", url="webcal://example.com/team.ics")
    sub_id = res1["subscription"]["id"]
    rad_id = res1["subscription"]["radicale_calendar_id"]
    assert rad_id.startswith("ext-team-feed")
    assert res1["status"] == "synced"
    assert res1["added"] == 2
    assert len(caldav.events[rad_id]) == 2

    # Conditional 304 no-op
    res2 = await svc.sync_subscription(sub_id, force=False)
    assert res2["status"] == "not_modified"

    # Update removes evt-2 and changes evt-1
    updated_ics = SAMPLE_ICS.replace(b"SUMMARY:Standup", b"SUMMARY:Daily Standup").split(
        b"BEGIN:VEVENT\nUID:evt-2"
    )[0] + b"END:VCALENDAR\n"
    feed_state["body"] = updated_ics
    feed_state["etag"] = '"v2"'

    res3 = await svc.sync_subscription(sub_id, force=False)
    assert res3["status"] == "synced"
    assert res3["added"] == 0
    assert res3["updated"] == 1
    assert res3["removed"] == 1
    assert len(caldav.events[rad_id]) == 1

    # Listed calendars mark subscription as read-only
    cals = await caldav.list_calendars()
    sub_cal = next(c for c in cals if c["id"] == rad_id)
    assert sub_cal["read_only"] is True
    assert sub_cal["source"] == "subscription"

    # Delete removes Radicale collection + DB row
    assert await svc.delete_subscription(sub_id) is True
    assert rad_id not in caldav.calendars
    assert db.list_external_calendars() == []


@pytest.mark.asyncio
async def test_import_ics_upsert_and_copy_and_readonly_guard(tmp_path):
    db = OverlayDB(tmp_path / "test.db")
    caldav = FakeCalDAV(db)

    r1 = await import_ics_into_calendar(
        caldav, calendar_id="personal", raw_bytes=SAMPLE_ICS, mode="upsert"
    )
    assert r1["imported"] == 2
    assert r1["updated"] == 0

    # Re-importing the exact same file updates instead of duplicating
    r2 = await import_ics_into_calendar(
        caldav, calendar_id="personal", raw_bytes=SAMPLE_ICS, mode="upsert"
    )
    assert r2["imported"] == 0
    assert r2["updated"] == 2
    assert len(caldav.events["personal"]) == 2

    # Copy mode generates fresh UIDs
    r3 = await import_ics_into_calendar(
        caldav, calendar_id="personal", raw_bytes=SAMPLE_ICS, mode="copy"
    )
    assert r3["imported"] == 2
    assert len(caldav.events["personal"]) == 4

    # Read-only subscription calendar refuses import
    await caldav.create_calendar(name="Sub", slug="ext-sub")
    db.create_external_calendar(
        radicale_calendar_id="ext-sub",
        name="Sub",
        url="https://example.com/s.ics",
        color_hex="#5B8DEF",
        refresh_minutes=60,
    )
    with pytest.raises(PermissionError):
        await import_ics_into_calendar(
            caldav, calendar_id="ext-sub", raw_bytes=SAMPLE_ICS, mode="upsert"
        )
