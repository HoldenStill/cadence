"""RFC 5545 recurrence building, expansion, and all/single/following edits & deletes.

Uses `icalendar` and `recurring-ical-events` — never hand-rolls RRULE parsing.
"""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import recurring_ical_events
from icalendar import Alarm, Calendar, Event, vRecur


def normalize_reminder_minutes(values: list[int] | None) -> list[int]:
    """Deduplicate, validate, and sort non-negative reminder offsets (minutes before start)."""
    if not values:
        return []
    out: set[int] = set()
    for v in values:
        m = int(v)
        if m < 0 or m > 40320:
            raise ValueError("Reminder minutes must be between 0 and 40320 (4 weeks)")
        out.add(m)
    return sorted(out)


def _extract_valarm_minutes(comp: Event, fallback: Event | None = None) -> list[int]:
    """Extract relative-before-start VALARM offsets in whole minutes from a VEVENT."""

    def _from_event(ev: Event) -> list[int]:
        found: set[int] = set()
        for sub in ev.subcomponents:
            if sub.name != "VALARM":
                continue
            trig = sub.get("TRIGGER")
            if trig is None:
                continue
            val = getattr(trig, "dt", None)
            if isinstance(val, timedelta):
                total_seconds = val.total_seconds()
                if total_seconds <= 0:
                    found.add(int(round(abs(total_seconds) / 60)))
        return sorted(found)

    mins = _from_event(comp)
    if not mins and fallback is not None and fallback is not comp:
        mins = _from_event(fallback)
    return mins


def _set_valarms(ev: Event, reminder_minutes: list[int]) -> None:
    """Replace DISPLAY VALARM subcomponents on a VEVENT with the specified minute offsets."""
    ev.subcomponents = [
        sub
        for sub in ev.subcomponents
        if not (sub.name == "VALARM" and str(sub.get("ACTION", "DISPLAY")).upper() == "DISPLAY")
    ]
    for m in normalize_reminder_minutes(reminder_minutes):
        alarm = Alarm()
        alarm.add("action", "DISPLAY")
        alarm.add("description", "Reminder")
        alarm.add("trigger", timedelta(minutes=-m))
        ev.add_component(alarm)


def parse_dt(value: str, default_tz: str, all_day: bool = False) -> datetime | date:
    """Parse ISO-8601 date or datetime string into timezone-aware datetime or date."""
    raw = value.strip()
    if all_day or (len(raw) == 10 and raw[4] == "-" and raw[7] == "-"):
        return date.fromisoformat(raw[:10])
    if raw.endswith("Z"):
        raw = raw[:-1] + "+00:00"
    dt = datetime.fromisoformat(raw)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=ZoneInfo(default_tz))
    return dt


def format_dt(val: datetime | date, target_tz: str | None = None) -> tuple[str, bool]:
    """Format a datetime/date for API output. Returns (iso_string, is_all_day)."""
    if isinstance(val, datetime):
        if target_tz and val.tzinfo is not None:
            val = val.astimezone(ZoneInfo(target_tz))
        return val.isoformat(), False
    return val.isoformat(), True


def normalize_rrule(rrule_str: str) -> str:
    s = rrule_str.strip()
    if s.upper().startswith("RRULE:"):
        s = s[6:]
    return s


def _same_instant_or_date(a: datetime | date, b: datetime | date) -> bool:
    if isinstance(a, datetime) and isinstance(b, datetime):
        a_utc = a.astimezone(UTC) if a.tzinfo else a.replace(tzinfo=UTC)
        b_utc = b.astimezone(UTC) if b.tzinfo else b.replace(tzinfo=UTC)
        return abs((a_utc - b_utc).total_seconds()) < 1
    if isinstance(a, datetime) and not isinstance(b, datetime):
        return a.date() == b
    if isinstance(b, datetime) and not isinstance(a, datetime):
        return a == b.date()
    return a == b


def _is_on_or_after(candidate: datetime | date, pivot: datetime | date) -> bool:
    if isinstance(candidate, datetime) and isinstance(pivot, datetime):
        c_utc = candidate.astimezone(UTC) if candidate.tzinfo else candidate.replace(tzinfo=UTC)
        p_utc = pivot.astimezone(UTC) if pivot.tzinfo else pivot.replace(tzinfo=UTC)
        return c_utc >= p_utc
    c_d = candidate.date() if isinstance(candidate, datetime) else candidate
    p_d = pivot.date() if isinstance(pivot, datetime) else pivot
    return c_d >= p_d


def build_ics_event(
    *,
    uid: str | None = None,
    title: str,
    start: datetime | date,
    end: datetime | date,
    timezone: str = "America/Chicago",
    description: str | None = None,
    location: str | None = None,
    rrule: str | None = None,
    color_hex: str | None = None,
    reminder_minutes: list[int] | None = None,
) -> tuple[str, str]:
    """Build a fresh VCALENDAR string with one VEVENT. Returns (uid, ics_text)."""
    event_uid = uid or f"{uuid.uuid4()}@cadence"
    cal = Calendar()
    cal.add("prodid", "-//Cadence//Planner//EN")
    cal.add("version", "2.0")

    ev = Event()
    ev.add("uid", event_uid)
    ev.add("dtstamp", datetime.now(UTC))
    ev.add("summary", title)

    if isinstance(start, datetime):
        tz = ZoneInfo(timezone)
        start_local = start.astimezone(tz) if start.tzinfo else start.replace(tzinfo=tz)
        end_local = (
            end.astimezone(tz)
            if isinstance(end, datetime) and end.tzinfo
            else (
                end.replace(tzinfo=tz)
                if isinstance(end, datetime)
                else start_local + timedelta(hours=1)
            )
        )
        ev.add("dtstart", start_local)
        ev.add("dtend", end_local)
    else:
        end_d = (
            end
            if (isinstance(end, date) and not isinstance(end, datetime))
            else start + timedelta(days=1)
        )
        if end_d <= start:
            end_d = start + timedelta(days=1)
        ev.add("dtstart", start)
        ev.add("dtend", end_d)

    if description is not None:
        ev.add("description", description)
    if location is not None:
        ev.add("location", location)
    if rrule:
        ev.add("rrule", vRecur.from_ical(normalize_rrule(rrule)))
    if color_hex:
        ev.add("color", color_hex.upper())
    if reminder_minutes is not None:
        _set_valarms(ev, reminder_minutes)

    cal.add_component(ev)
    return event_uid, cal.to_ical().decode("utf-8")


def _extract_master_and_overrides(cal: Calendar) -> tuple[Event | None, list[Event]]:
    master: Event | None = None
    overrides: list[Event] = []
    for comp in cal.walk("VEVENT"):
        if comp.get("RECURRENCE-ID") is not None:
            overrides.append(comp)
        elif master is None:
            master = comp
    return master, overrides


def _get_rrule_str(ev: Event) -> str | None:
    rrule = ev.get("RRULE")
    if rrule is None:
        return None
    return rrule.to_ical().decode("utf-8")


def expand_calendar_events(
    ics_texts: list[str],
    range_start: datetime,
    range_end: datetime,
    target_tz: str,
) -> list[dict[str, Any]]:
    """Expand raw VCALENDAR strings over [range_start, range_end] using recurring-ical-events."""
    results: list[dict[str, Any]] = []
    for raw in ics_texts:
        try:
            cal = Calendar.from_ical(raw)
        except Exception:
            continue
        master, _ = _extract_master_and_overrides(cal)
        master_rrule = _get_rrule_str(master) if master is not None else None
        is_recurring = master_rrule is not None

        try:
            expanded = recurring_ical_events.of(cal).between(range_start, range_end)
        except Exception:
            continue

        for comp in expanded:
            uid = str(comp.get("UID", ""))
            if not uid:
                continue
            dtstart_prop = comp.get("DTSTART")
            if dtstart_prop is None:
                continue
            start_val = dtstart_prop.dt
            dtend_prop = comp.get("DTEND")
            if dtend_prop is not None:
                end_val = dtend_prop.dt
            else:
                duration_prop = comp.get("DURATION")
                if duration_prop is not None:
                    end_val = start_val + duration_prop.dt
                elif isinstance(start_val, datetime):
                    end_val = start_val + timedelta(hours=1)
                else:
                    end_val = start_val + timedelta(days=1)

            start_iso, all_day = format_dt(
                start_val,
                target_tz
                if not isinstance(start_val, date) or isinstance(start_val, datetime)
                else None,
            )
            end_iso, _ = format_dt(end_val, target_tz if isinstance(end_val, datetime) else None)

            rec_id_prop = comp.get("RECURRENCE-ID")
            occ_start = None
            if rec_id_prop is not None:
                occ_start, _ = format_dt(
                    rec_id_prop.dt, target_tz if isinstance(rec_id_prop.dt, datetime) else None
                )
            elif is_recurring:
                occ_start = start_iso

            color_prop = comp.get("COLOR")
            color_hex = str(color_prop) if color_prop is not None else None
            if not color_hex and master is not None and master.get("COLOR") is not None:
                color_hex = str(master.get("COLOR"))

            tz_name = None
            if isinstance(start_val, datetime) and start_val.tzinfo is not None:
                tz_name = getattr(start_val.tzinfo, "key", None) or str(start_val.tzinfo)

            results.append(
                {
                    "uid": uid,
                    "title": str(comp.get("SUMMARY", "(No title)")),
                    "start": start_iso,
                    "end": end_iso,
                    "all_day": all_day,
                    "timezone": tz_name,
                    "description": str(comp.get("DESCRIPTION"))
                    if comp.get("DESCRIPTION") is not None
                    else None,
                    "location": str(comp.get("LOCATION"))
                    if comp.get("LOCATION") is not None
                    else None,
                    "rrule": master_rrule,
                    "is_recurring": is_recurring,
                    "occurrence_start": occ_start,
                    "is_exception": rec_id_prop is not None,
                    "ics_color": color_hex,
                    "reminder_minutes": _extract_valarm_minutes(
                        comp, None if rec_id_prop is not None else master
                    ),
                }
            )
    results.sort(key=lambda item: item["start"])
    return results


def _apply_updates(
    ev: Event,
    *,
    title: str | None = None,
    start: datetime | date | None = None,
    end: datetime | date | None = None,
    timezone: str | None = None,
    description: str | None = None,
    location: str | None = None,
    rrule: str | None = None,
    color_hex: str | None = None,
    reminder_minutes: list[int] | None = None,
) -> None:
    ev.pop("DTSTAMP", None)
    ev.add("dtstamp", datetime.now(UTC))
    if title is not None:
        ev.pop("SUMMARY", None)
        ev.add("summary", title)
    if start is not None:
        ev.pop("DTSTART", None)
        if isinstance(start, datetime) and timezone:
            tz = ZoneInfo(timezone)
            start = start.astimezone(tz) if start.tzinfo else start.replace(tzinfo=tz)
        ev.add("dtstart", start)
    if end is not None:
        ev.pop("DTEND", None)
        if isinstance(end, datetime) and timezone:
            tz = ZoneInfo(timezone)
            end = end.astimezone(tz) if end.tzinfo else end.replace(tzinfo=tz)
        ev.add("dtend", end)
    if description is not None:
        ev.pop("DESCRIPTION", None)
        if description != "":
            ev.add("description", description)
    if location is not None:
        ev.pop("LOCATION", None)
        if location != "":
            ev.add("location", location)
    if rrule is not None:
        ev.pop("RRULE", None)
        if rrule != "":
            ev.add("rrule", vRecur.from_ical(normalize_rrule(rrule)))
    if color_hex is not None:
        ev.pop("COLOR", None)
        if color_hex != "":
            ev.add("color", color_hex.upper())
    if reminder_minutes is not None:
        _set_valarms(ev, reminder_minutes)


def _append_exdate(master: Event, occ_dt: datetime | date) -> None:
    existing_exdates = master.get("EXDATE")
    dt_to_add = occ_dt
    master_start = master.get("DTSTART").dt
    if isinstance(master_start, datetime) and isinstance(dt_to_add, datetime):
        if master_start.tzinfo is not None and dt_to_add.tzinfo is not None:
            dt_to_add = dt_to_add.astimezone(master_start.tzinfo)
    if existing_exdates is None:
        master.add("exdate", dt_to_add)
    else:
        exdate_list = existing_exdates if isinstance(existing_exdates, list) else [existing_exdates]
        already_present = any(
            _same_instant_or_date(d.dt, dt_to_add)
            for item in exdate_list
            for d in getattr(item, "dts", [])
        )
        if not already_present:
            master.add("exdate", dt_to_add)


def _truncate_master_until(master: Event, occ_dt: datetime | date) -> bool:
    """Truncate master RRULE with UNTIL before occ_dt. Returns False if series becomes empty."""
    master_start = master.get("DTSTART").dt
    if _is_on_or_after(master_start, occ_dt):
        return False

    rrule = master.get("RRULE")
    if rrule is None:
        return True

    rrule_dict = dict(rrule)
    rrule_dict.pop("COUNT", None)
    if isinstance(master_start, datetime):
        if isinstance(occ_dt, datetime):
            until_val = (
                occ_dt.astimezone(UTC) if occ_dt.tzinfo else occ_dt.replace(tzinfo=UTC)
            ) - timedelta(seconds=1)
        else:
            until_val = datetime(occ_dt.year, occ_dt.month, occ_dt.day, tzinfo=UTC) - timedelta(
                seconds=1
            )
    else:
        d = occ_dt.date() if isinstance(occ_dt, datetime) else occ_dt
        until_val = d - timedelta(days=1)

    rrule_dict["UNTIL"] = [until_val]
    master.pop("RRULE", None)
    master.add("rrule", vRecur(rrule_dict))
    return True


def update_ics_event(
    raw_ics: str,
    *,
    scope: str = "all",
    occurrence_start: datetime | date | None = None,
    title: str | None = None,
    start: datetime | date | None = None,
    end: datetime | date | None = None,
    timezone: str | None = None,
    description: str | None = None,
    location: str | None = None,
    rrule: str | None = None,
    color_hex: str | None = None,
    reminder_minutes: list[int] | None = None,
) -> tuple[str, str | None, str | None]:
    """Update a VCALENDAR resource for scope in {'all', 'single', 'following'}.

    Returns (updated_master_ics, new_series_uid_or_none, new_series_ics_or_none).
    """
    cal = Calendar.from_ical(raw_ics)
    master, overrides = _extract_master_and_overrides(cal)
    if master is None:
        raise ValueError("VCALENDAR contains no master VEVENT")

    if scope == "all" or master.get("RRULE") is None:
        _apply_updates(
            master,
            title=title,
            start=start,
            end=end,
            timezone=timezone,
            description=description,
            location=location,
            rrule=rrule,
            color_hex=color_hex,
            reminder_minutes=reminder_minutes,
        )
        return cal.to_ical().decode("utf-8"), None, None

    if occurrence_start is None:
        raise ValueError(
            "occurrence_start is required when editing a single or following occurrence"
        )

    if scope == "single":
        target_override = None
        for ov in overrides:
            if _same_instant_or_date(ov.get("RECURRENCE-ID").dt, occurrence_start):
                target_override = ov
                break

        master_start = master.get("DTSTART").dt
        master_end = master.get("DTEND").dt if master.get("DTEND") is not None else None
        master_dur = master.get("DURATION").dt if master.get("DURATION") is not None else None
        if master_end is not None:
            duration = master_end - master_start
        elif master_dur is not None:
            duration = master_dur
        elif isinstance(master_start, datetime):
            duration = timedelta(hours=1)
        else:
            duration = timedelta(days=1)

        if target_override is None:
            target_override = Event()
            target_override.add("uid", master.get("UID"))
            target_override.add("summary", str(master.get("SUMMARY", "")))
            if master.get("DESCRIPTION") is not None:
                target_override.add("description", str(master.get("DESCRIPTION")))
            if master.get("LOCATION") is not None:
                target_override.add("location", str(master.get("LOCATION")))
            if master.get("COLOR") is not None:
                target_override.add("color", str(master.get("COLOR")))
            master_alarms = _extract_valarm_minutes(master)
            if master_alarms:
                _set_valarms(target_override, master_alarms)
            rec_id = occurrence_start
            if (
                isinstance(master_start, datetime)
                and isinstance(rec_id, datetime)
                and master_start.tzinfo is not None
            ):
                rec_id = rec_id.astimezone(master_start.tzinfo)
            target_override.add("recurrence-id", rec_id)
            target_override.add("dtstart", start if start is not None else rec_id)
            target_override.add("dtend", end if end is not None else (rec_id + duration))
            cal.add_component(target_override)
        elif start is not None and end is None and target_override.get("DTEND") is not None:
            old_start = target_override.get("DTSTART").dt
            old_end = target_override.get("DTEND").dt
            end = start + (old_end - old_start)

        _apply_updates(
            target_override,
            title=title,
            start=start,
            end=end,
            timezone=timezone,
            description=description,
            location=location,
            color_hex=color_hex,
            reminder_minutes=reminder_minutes,
        )
        return cal.to_ical().decode("utf-8"), None, None

    if scope == "following":
        master_start = master.get("DTSTART").dt
        master_end = master.get("DTEND").dt if master.get("DTEND") is not None else None
        master_dur = master.get("DURATION").dt if master.get("DURATION") is not None else None
        if master_end is not None:
            duration = master_end - master_start
        elif master_dur is not None:
            duration = master_dur
        elif isinstance(master_start, datetime):
            duration = timedelta(hours=1)
        else:
            duration = timedelta(days=1)
        master_tz = timezone or (
            getattr(master_start.tzinfo, "key", None)
            if isinstance(master_start, datetime) and master_start.tzinfo
            else "America/Chicago"
        )

        # Build the new split series first
        new_start = start if start is not None else occurrence_start
        new_end = end if end is not None else (new_start + duration)
        new_title = title if title is not None else str(master.get("SUMMARY", ""))
        new_desc = (
            description
            if description is not None
            else (str(master.get("DESCRIPTION")) if master.get("DESCRIPTION") is not None else None)
        )
        new_loc = (
            location
            if location is not None
            else (str(master.get("LOCATION")) if master.get("LOCATION") is not None else None)
        )
        new_rrule = rrule if rrule is not None else _get_rrule_str(master)
        new_color = (
            color_hex
            if color_hex is not None
            else (str(master.get("COLOR")) if master.get("COLOR") is not None else None)
        )
        new_reminders = (
            reminder_minutes
            if reminder_minutes is not None
            else _extract_valarm_minutes(master)
        )
        new_uid, new_ics = build_ics_event(
            title=new_title,
            start=new_start,
            end=new_end,
            timezone=master_tz,
            description=new_desc,
            location=new_loc,
            rrule=new_rrule,
            color_hex=new_color,
            reminder_minutes=new_reminders,
        )

        # Truncate original master and remove overrides >= occurrence_start
        keep_master = _truncate_master_until(master, occurrence_start)
        if not keep_master:
            return "", new_uid, new_ics

        cal.subcomponents = [
            c
            for c in cal.subcomponents
            if not (
                c.name == "VEVENT"
                and c.get("RECURRENCE-ID") is not None
                and _is_on_or_after(c.get("RECURRENCE-ID").dt, occurrence_start)
            )
        ]
        return cal.to_ical().decode("utf-8"), new_uid, new_ics

    raise ValueError(f"Unsupported recurrence scope: {scope}")


def delete_ics_event(
    raw_ics: str,
    *,
    scope: str = "all",
    occurrence_start: datetime | date | None = None,
) -> str | None:
    """Delete from a VCALENDAR resource for scope in {'all', 'single', 'following'}.

    Returns updated ICS string to PUT back, or None if the entire resource should be DELETEd.
    """
    cal = Calendar.from_ical(raw_ics)
    master, _ = _extract_master_and_overrides(cal)
    if master is None or scope == "all" or master.get("RRULE") is None:
        return None

    if occurrence_start is None:
        raise ValueError(
            "occurrence_start is required when deleting a single or following occurrence"
        )

    if scope == "single":
        _append_exdate(master, occurrence_start)
        cal.subcomponents = [
            c
            for c in cal.subcomponents
            if not (
                c.name == "VEVENT"
                and c.get("RECURRENCE-ID") is not None
                and _same_instant_or_date(c.get("RECURRENCE-ID").dt, occurrence_start)
            )
        ]
        return cal.to_ical().decode("utf-8")

    if scope == "following":
        keep_master = _truncate_master_until(master, occurrence_start)
        if not keep_master:
            return None
        cal.subcomponents = [
            c
            for c in cal.subcomponents
            if not (
                c.name == "VEVENT"
                and c.get("RECURRENCE-ID") is not None
                and _is_on_or_after(c.get("RECURRENCE-ID").dt, occurrence_start)
            )
        ]
        return cal.to_ical().decode("utf-8")

    raise ValueError(f"Unsupported recurrence scope: {scope}")
