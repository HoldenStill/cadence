"""Milestone 2 live integration tests against running Radicale & Vikunja containers."""

from __future__ import annotations

import asyncio
import os
import uuid

import httpx


async def test_auth_enforcement(anon_client, authed_client):
    r_unauth = await anon_client.get("/api/calendars")
    assert r_unauth.status_code == 401

    r_bad_pw = await anon_client.post("/api/auth/login", json={"password": "definitely-wrong"})
    assert r_bad_pw.status_code == 401

    r_health = await anon_client.get("/api/health")
    assert r_health.status_code == 200
    assert r_health.json()["radicale"] is True
    assert r_health.json()["vikunja"] is True
    assert r_health.json()["sqlite"] is True

    r_ok = await authed_client.get("/api/calendars")
    assert r_ok.status_code == 200


async def test_event_crud_color_metadata_and_ics_color(authed_client):
    title = f"Color Test {uuid.uuid4().hex[:6]}"
    create_resp = await authed_client.post(
        "/api/events",
        json={
            "title": title,
            "start_datetime": "2026-12-22T10:00:00-06:00",
            "end_datetime": "2026-12-22T11:00:00-06:00",
            "color_hex": "#2EA89E",
            "description": "Integration test event",
            "notes_md": "# Sidecar note",
        },
    )
    assert create_resp.status_code == 201, create_resp.text
    ev = create_resp.json()
    uid = ev["uid"]
    cal_id = ev["calendar_id"]
    try:
        # Read back enriched event with merged SQLite metadata
        list_resp = await authed_client.get(
            "/api/events",
            params={"start": "2026-12-22T00:00:00-06:00", "end": "2026-12-22T23:59:59-06:00"},
        )
        assert list_resp.status_code == 200
        found = [x for x in list_resp.json() if x["uid"] == uid]
        assert len(found) == 1
        assert found[0]["color_hex"] == "#2EA89E"
        assert found[0]["notes_md"] == "# Sidecar note"

        # Verify RFC 7986 COLOR property mirrored in raw .ics
        raw_resp = await authed_client.get(f"/api/events/{uid}/raw", params={"calendar_id": cal_id})
        assert raw_resp.status_code == 200
        assert "COLOR:#2EA89E" in raw_resp.json()["ics"].upper()

        # Update title & color
        upd_resp = await authed_client.patch(
            f"/api/events/{uid}",
            json={"calendar_id": cal_id, "title": title + " Updated", "color_hex": "#D99A3B"},
        )
        assert upd_resp.status_code == 200
        raw_after = await authed_client.get(
            f"/api/events/{uid}/raw", params={"calendar_id": cal_id}
        )
        assert "COLOR:#D99A3B" in raw_after.json()["ics"].upper()
    finally:
        del_resp = await authed_client.delete(f"/api/events/{uid}", params={"calendar_id": cal_id})
        assert del_resp.status_code == 200


async def test_live_recurrence_scopes_all_single_following(authed_client):
    create_resp = await authed_client.post(
        "/api/events",
        json={
            "title": "Live Series",
            "start_datetime": "2027-01-04T09:00:00-06:00",
            "end_datetime": "2027-01-04T10:00:00-06:00",
            "rrule": "FREQ=WEEKLY;BYDAY=MO,WE,FR;COUNT=6",
        },
    )
    assert create_resp.status_code == 201
    ev = create_resp.json()
    uid = ev["uid"]
    cal_id = ev["calendar_id"]
    new_uid = None
    try:
        # 1. Single edit (Jan 6)
        r_single = await authed_client.patch(
            f"/api/events/{uid}",
            json={
                "calendar_id": cal_id,
                "scope": "single",
                "occurrence_start": "2027-01-06T09:00:00-06:00",
                "title": "Live Single Override",
            },
        )
        assert r_single.status_code == 200

        # 2. Single delete (Jan 8)
        r_del_one = await authed_client.delete(
            f"/api/events/{uid}",
            params={
                "calendar_id": cal_id,
                "scope": "single",
                "occurrence_start": "2027-01-08T09:00:00-06:00",
            },
        )
        assert r_del_one.status_code == 200
        assert r_del_one.json()["deleted_resource"] is False

        # 3. Following edit (Jan 11 onward)
        r_follow = await authed_client.patch(
            f"/api/events/{uid}",
            json={
                "calendar_id": cal_id,
                "scope": "following",
                "occurrence_start": "2027-01-11T09:00:00-06:00",
                "title": "Live Split Series",
            },
        )
        assert r_follow.status_code == 200
        new_uid = r_follow.json()["uid"]
        assert new_uid != uid

        items = (
            await authed_client.get(
                "/api/events",
                params={"start": "2027-01-01T00:00:00-06:00", "end": "2027-01-31T23:59:59-06:00"},
            )
        ).json()
        mine = [x for x in items if x["uid"] in (uid, new_uid)]
        titles_by_day = {x["start"][:10]: x["title"] for x in mine}
        assert titles_by_day["2027-01-04"] == "Live Series"
        assert titles_by_day["2027-01-06"] == "Live Single Override"
        assert "2027-01-08" not in titles_by_day
        assert titles_by_day["2027-01-11"] == "Live Split Series"
    finally:
        await authed_client.delete(f"/api/events/{uid}", params={"calendar_id": cal_id})
        if new_uid and new_uid != uid:
            await authed_client.delete(f"/api/events/{new_uid}", params={"calendar_id": cal_id})


async def test_ctag_cache_hit_and_out_of_band_invalidation(authed_client):
    create_resp = await authed_client.post(
        "/api/events",
        json={
            "title": "Cache Initial",
            "start_datetime": "2026-12-23T12:00:00-06:00",
            "end_datetime": "2026-12-23T13:00:00-06:00",
        },
    )
    assert create_resp.status_code == 201
    ev = create_resp.json()
    uid, cal_id = ev["uid"], ev["calendar_id"]
    try:
        # First read -> miss populates cache
        await authed_client.get(
            "/api/events",
            params={
                "start": "2026-12-23T00:00:00-06:00",
                "end": "2026-12-23T23:59:59-06:00",
                "cleanup": "false",
            },
        )
        s1 = (await authed_client.get("/api/events/cache-stats")).json()

        # Second read -> MUST hit CTag cache
        await authed_client.get(
            "/api/events",
            params={
                "start": "2026-12-23T00:00:00-06:00",
                "end": "2026-12-23T23:59:59-06:00",
                "cleanup": "false",
            },
        )
        s2 = (await authed_client.get("/api/events/cache-stats")).json()
        assert s2["hits"] > s1["hits"], f"Expected cache hit increase: {s1} -> {s2}"

        # Out-of-band direct PUT to Radicale bypassing FastAPI
        raw = (
            await authed_client.get(f"/api/events/{uid}/raw", params={"calendar_id": cal_id})
        ).json()["ics"]
        mutated = raw.replace("Cache Initial", "Cache OOB Updated")
        radicale_url = os.environ["RADICALE_URL"].rstrip("/")
        rad_user = os.environ["RADICALE_USER"]
        rad_pw = os.environ["RADICALE_PASSWORD"]
        async with httpx.AsyncClient(auth=(rad_user, rad_pw), timeout=10.0) as raw_client:
            put = await raw_client.put(
                f"{radicale_url}/{rad_user}/{cal_id}/{uid}.ics",
                headers={"Content-Type": "text/calendar; charset=utf-8"},
                content=mutated.encode("utf-8"),
            )
            assert put.status_code in (200, 201, 204)

        # Wait past the 1.5s calendar-list micro-TTL so the next read fetches the live CTag
        await asyncio.sleep(1.6)

        # Third read -> MUST invalidate cache and return updated summary
        ev_list = (
            await authed_client.get(
                "/api/events",
                params={
                    "start": "2026-12-23T00:00:00-06:00",
                    "end": "2026-12-23T23:59:59-06:00",
                    "cleanup": "false",
                },
            )
        ).json()
        s3 = (await authed_client.get("/api/events/cache-stats")).json()
        assert s3["misses"] > s2["misses"], f"Expected cache miss after OOB write: {s2} -> {s3}"
        target = [x for x in ev_list if x["uid"] == uid][0]
        assert target["title"] == "Cache OOB Updated"
    finally:
        await authed_client.delete(f"/api/events/{uid}", params={"calendar_id": cal_id})


async def test_task_crud_atomic_link_symmetric_completion_and_orphan_cleanup(
    authed_client, live_app
):
    task_resp = await authed_client.post(
        "/api/tasks",
        json={"title": f"Block Task {uuid.uuid4().hex[:6]}", "priority": 3},
    )
    assert task_resp.status_code == 201, task_resp.text
    task_id = task_resp.json()["id"]
    uid = None
    cal_id = None
    try:
        # Atomic schedule_task
        sched_resp = await authed_client.post(
            "/api/schedule-task",
            json={
                "task_id": task_id,
                "start_datetime": "2026-12-24T14:00:00-06:00",
                "duration_minutes": 45,
                "color_hex": "#9A6FD6",
            },
        )
        assert sched_resp.status_code == 201, sched_resp.text
        body = sched_resp.json()
        uid = body["event"]["uid"]
        cal_id = body["event"]["calendar_id"]
        assert body["event"]["completion_state"] == "open"

        # Symmetric completion: checking off event marks linked task done
        comp_resp = await authed_client.post(f"/api/events/{uid}/complete", params={"done": "true"})
        assert comp_resp.status_code == 200
        assert comp_resp.json()["updated_task_count"] == 1

        ev_list = (
            await authed_client.get(
                "/api/events",
                params={"start": "2026-12-24T00:00:00-06:00", "end": "2026-12-24T23:59:59-06:00"},
            )
        ).json()
        target = [x for x in ev_list if x["uid"] == uid][0]
        assert target["completion_state"] == "all_done"

        # Out-of-band delete directly in Radicale bypassing FastAPI
        radicale_url = os.environ["RADICALE_URL"].rstrip("/")
        rad_user = os.environ["RADICALE_USER"]
        rad_pw = os.environ["RADICALE_PASSWORD"]
        async with httpx.AsyncClient(auth=(rad_user, rad_pw), timeout=10.0) as raw_client:
            r_del = await raw_client.delete(f"{radicale_url}/{rad_user}/{cal_id}/{uid}.ics")
            assert r_del.status_code in (200, 204)

        # Trigger orphan cleanup explicitly (GET /api/events throttles cleanup to 300s)
        cleanup_resp = await authed_client.post("/api/sync/cleanup")
        assert cleanup_resp.status_code == 200
        # Assert SQLite link and event_metadata rows were pruned!
        db = live_app.state.db
        assert db.list_links(event_uid=uid) == []
        assert db.get_event_metadata(uid) is None
    finally:
        await authed_client.delete(f"/api/tasks/{task_id}")
