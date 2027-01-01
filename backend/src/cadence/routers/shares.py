"""Dynamic read-only consolidated .ics share feeds and management API."""

from __future__ import annotations

import asyncio
import hmac
import secrets
from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, Response, status
from icalendar import Calendar, Event

from cadence.auth import require_ui_auth
from cadence.caldav_client import CalDAVClient
from cadence.db import OverlayDB
from cadence.deps import get_caldav, get_db, get_sync
from cadence.models import ShareFeedCreate, ShareFeedOut, ShareFeedUpdate
from cadence.sync_service import SyncService

SAFE_BUSY_PROPS = (
    "DTSTAMP",
    "DTSTART",
    "DTEND",
    "DURATION",
    "RRULE",
    "RDATE",
    "EXDATE",
    "RECURRENCE-ID",
    "STATUS",
    "TRANSP",
)

api_router = APIRouter(
    prefix="/api/shares",
    tags=["shares"],
    dependencies=[Depends(require_ui_auth)],
)

public_router = APIRouter(tags=["shares-public"])


@api_router.get("", response_model=list[ShareFeedOut])
async def list_share_feeds(db: OverlayDB = Depends(get_db)):
    return db.list_share_feeds()


@api_router.post("", response_model=ShareFeedOut, status_code=status.HTTP_201_CREATED)
async def create_share_feed(payload: ShareFeedCreate, db: OverlayDB = Depends(get_db)):
    token = secrets.token_urlsafe(32)
    return db.create_share_feed(
        token=token,
        name=payload.name,
        color_hex=payload.color_hex,
        default_privacy=payload.default_privacy,
        calendars=[c.model_dump() for c in payload.calendars],
        enabled=payload.enabled,
    )


@api_router.patch("/{feed_id}", response_model=ShareFeedOut)
async def update_share_feed(
    feed_id: int,
    payload: ShareFeedUpdate,
    db: OverlayDB = Depends(get_db),
):
    data = payload.model_dump(exclude_unset=True)
    if "calendars" in data and data["calendars"] is not None:
        data["calendars"] = [
            c.model_dump() if hasattr(c, "model_dump") else c for c in data["calendars"]
        ]
    updated = db.update_share_feed(feed_id, **data)
    if not updated:
        raise HTTPException(status_code=404, detail=f"Share feed {feed_id} not found")
    return updated


@api_router.post("/{feed_id}/regenerate", response_model=ShareFeedOut)
async def regenerate_share_feed_token(feed_id: int, db: OverlayDB = Depends(get_db)):
    updated = db.update_share_feed(feed_id, token=secrets.token_urlsafe(32))
    if not updated:
        raise HTTPException(status_code=404, detail=f"Share feed {feed_id} not found")
    return updated


@api_router.delete("/{feed_id}")
async def delete_share_feed(feed_id: int, db: OverlayDB = Depends(get_db)):
    if not db.delete_share_feed(feed_id):
        raise HTTPException(status_code=404, detail=f"Share feed {feed_id} not found")
    return {"deleted": True, "feed_id": feed_id}


def _merge_share_ics(
    *,
    feed_name: str,
    feed_color: str | None,
    timezone_name: str,
    items: list[tuple[str, str]],
) -> bytes:
    """Merge (raw_ics, effective_privacy) items into one RFC 5545 VCALENDAR payload."""
    merged = Calendar()
    merged.add("prodid", "-//Cadence//SharedFeed//EN")
    merged.add("version", "2.0")
    merged.add("calscale", "GREGORIAN")
    merged.add("method", "PUBLISH")
    merged.add("x-wr-calname", feed_name)
    merged.add("x-wr-timezone", timezone_name)
    merged.add("x-published-ttl", "PT15M")
    merged.add("refresh-interval", timedelta(minutes=15))
    if feed_color:
        merged.add("color", feed_color.upper())
        merged.add("x-apple-calendar-color", feed_color.upper())

    seen_tzids: set[str] = set()
    seen_uids: set[str] = set()
    for raw_ics, privacy in items:
        try:
            cal = Calendar.from_ical(raw_ics)
        except Exception:
            continue

        for tz_comp in cal.walk("VTIMEZONE"):
            tzid = str(tz_comp.get("TZID", ""))
            if tzid and tzid not in seen_tzids:
                seen_tzids.add(tzid)
                merged.add_component(tz_comp)

        for ev in cal.walk("VEVENT"):
            raw_uid = str(ev.get("UID", "")).strip()
            rec_id = str(ev.get("RECURRENCE-ID", "")).strip()
            dedupe_key = f"{raw_uid}|{rec_id}" if raw_uid else ""
            if dedupe_key and dedupe_key in seen_uids:
                continue
            if dedupe_key:
                seen_uids.add(dedupe_key)

            if privacy == "busy":
                # Strict allowlist so private VALARM descriptions, X-* fields, GEO, etc. never leak
                safe_ev = Event()
                if raw_uid:
                    safe_ev.add("uid", raw_uid)
                safe_ev.add("summary", "Busy")
                for prop in SAFE_BUSY_PROPS:
                    if ev.get(prop) is not None:
                        safe_ev.add(prop, ev.get(prop))
                if feed_color:
                    safe_ev.add("color", feed_color.upper())
                merged.add_component(safe_ev)
            else:
                merged.add_component(ev)

    return merged.to_ical()


@public_router.get("/share/{token}.ics", include_in_schema=False)
async def get_public_share_feed(
    token: str,
    db: OverlayDB = Depends(get_db),
    caldav: CalDAVClient = Depends(get_caldav),
    sync: SyncService = Depends(get_sync),
):
    feed = db.get_share_feed_by_token(token)
    if not feed or not feed["enabled"] or not hmac.compare_digest(feed["token"], token):
        raise HTTPException(status_code=404, detail="Share feed not found")

    tz_name = await sync.get_effective_timezone()
    configured = {c["calendar_id"]: c.get("privacy", "inherit") for c in feed["calendars"]}
    if not configured:
        ics_bytes = _merge_share_ics(
            feed_name=feed["name"],
            feed_color=feed.get("color_hex"),
            timezone_name=tz_name,
            items=[],
        )
    else:
        cals = await caldav.list_calendars()
        items: list[tuple[str, str]] = []
        for cal in cals:
            cal_id = cal["id"]
            if cal_id not in configured:
                continue
            override = configured[cal_id]
            effective_privacy = feed["default_privacy"] if override == "inherit" else override
            events_map = await asyncio.to_thread(caldav._get_cached_events_map_sync, cal)
            for raw_ics in events_map.values():
                items.append((raw_ics, effective_privacy))

        ics_bytes = _merge_share_ics(
            feed_name=feed["name"],
            feed_color=feed.get("color_hex"),
            timezone_name=tz_name,
            items=items,
        )

    return Response(
        content=ics_bytes,
        media_type="text/calendar; charset=utf-8",
        headers={
            "Cache-Control": "no-store, max-age=0",
            "Content-Disposition": 'inline; filename="cadence-shared.ics"',
        },
    )
