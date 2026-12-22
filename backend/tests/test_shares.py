"""Live integration tests for dynamic read-only consolidated .ics share feeds."""

from __future__ import annotations

import uuid

from icalendar import Calendar


async def test_share_feed_crud_merge_privacy_and_token_rotation(anon_client, authed_client):
    cal_a_name = f"ShareA-{uuid.uuid4().hex[:5]}"
    cal_b_name = f"ShareB-{uuid.uuid4().hex[:5]}"
    cal_a = (
        await authed_client.post(
            "/api/calendars", json={"name": cal_a_name, "color_hex": "#2EA89E"}
        )
    ).json()
    cal_b = (
        await authed_client.post(
            "/api/calendars", json={"name": cal_b_name, "color_hex": "#D99A3B"}
        )
    ).json()

    ev_a = (
        await authed_client.post(
            "/api/events",
            json={
                "title": "Public Lunch",
                "start_datetime": "2027-02-02T12:00:00-06:00",
                "end_datetime": "2027-02-02T13:00:00-06:00",
                "calendar_id": cal_a["id"],
                "description": "Cafe on Main",
                "location": "Downtown",
                "rrule": "FREQ=WEEKLY;COUNT=2",
            },
        )
    ).json()
    ev_b = (
        await authed_client.post(
            "/api/events",
            json={
                "title": "Confidential Strategy Review",
                "start_datetime": "2027-02-02T15:00:00-06:00",
                "end_datetime": "2027-02-02T16:00:00-06:00",
                "calendar_id": cal_b["id"],
                "description": "Super secret notes",
                "location": "Room 42",
            },
        )
    ).json()

    feed_id = None
    try:
        # Requires auth for management API
        assert (await anon_client.get("/api/shares")).status_code == 401

        # Create share feed: cal_a inherits 'full', cal_b overrides to 'busy'
        create_resp = await authed_client.post(
            "/api/shares",
            json={
                "name": "Partner Feed",
                "color_hex": "#5B8DEF",
                "default_privacy": "full",
                "calendars": [
                    {"calendar_id": cal_a["id"], "privacy": "inherit"},
                    {"calendar_id": cal_b["id"], "privacy": "busy"},
                ],
            },
        )
        assert create_resp.status_code == 201, create_resp.text
        feed = create_resp.json()
        feed_id = feed["id"]
        old_token = feed["token"]

        # Public capability URL works WITHOUT auth cookie
        pub_resp = await anon_client.get(f"/share/{old_token}.ics")
        assert pub_resp.status_code == 200
        assert "text/calendar" in pub_resp.headers["content-type"]
        assert "no-store" in pub_resp.headers["cache-control"]

        parsed = Calendar.from_ical(pub_resp.content)
        assert str(parsed.get("X-WR-CALNAME")) == "Partner Feed"
        vevents = {str(e.get("UID")): e for e in parsed.walk("VEVENT")}

        # Full calendar preserves title, description, location, and RRULE
        a_out = vevents[ev_a["uid"]]
        assert str(a_out.get("SUMMARY")) == "Public Lunch"
        assert str(a_out.get("DESCRIPTION")) == "Cafe on Main"
        assert str(a_out.get("LOCATION")) == "Downtown"
        assert a_out.get("RRULE") is not None

        # Busy calendar masks title and strips sensitive fields
        b_out = vevents[ev_b["uid"]]
        assert str(b_out.get("SUMMARY")) == "Busy"
        assert b_out.get("DESCRIPTION") is None
        assert b_out.get("LOCATION") is None

        # Regenerating token immediately invalidates old URL (404)
        regen = (await authed_client.post(f"/api/shares/{feed_id}/regenerate")).json()
        new_token = regen["token"]
        assert new_token != old_token
        assert (await anon_client.get(f"/share/{old_token}.ics")).status_code == 404
        assert (await anon_client.get(f"/share/{new_token}.ics")).status_code == 200

        # Invalid token returns 404
        assert (await anon_client.get("/share/not-a-real-token.ics")).status_code == 404
    finally:
        if feed_id is not None:
            await authed_client.delete(f"/api/shares/{feed_id}")
        await authed_client.delete(
            f"/api/events/{ev_a['uid']}", params={"calendar_id": cal_a["id"]}
        )
        await authed_client.delete(
            f"/api/events/{ev_b['uid']}", params={"calendar_id": cal_b["id"]}
        )
