#!/usr/bin/env python3
"""Seed realistic demo data into a running local Cadence instance.

Usage:
    python scripts/seed_demo_data.py
    python scripts/seed_demo_data.py --url http://127.0.0.1:8000 --password <pw>

Idempotent-ish: skips creating calendars/projects/labels that already exist by name.
Does NOT touch production unless you explicitly point --url at it.
"""

from __future__ import annotations

import argparse
import os
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import httpx


def _load_env_password() -> str:
    env_path = Path(__file__).resolve().parent.parent / ".env"
    if not env_path.exists():
        return os.environ.get("CADENCE_UI_PASSWORD", "")
    for line in env_path.read_text(encoding="utf-8").splitlines():
        if line.startswith("CADENCE_UI_PASSWORD="):
            return line.split("=", 1)[1].strip().strip('"').strip("'")
    return os.environ.get("CADENCE_UI_PASSWORD", "")


def main() -> None:
    parser = argparse.ArgumentParser(description="Preload sample data into Cadence.")
    parser.add_argument("--url", default="http://127.0.0.1:8000", help="Cadence base URL")
    parser.add_argument("--password", default="", help="CADENCE_UI_PASSWORD (reads .env if empty)")
    args = parser.parse_args()

    password = args.password or _load_env_password()
    base = args.url.rstrip("/")
    tz = ZoneInfo("America/Chicago")
    now = datetime.now(tz).replace(minute=0, second=0, microsecond=0)
    today = now.date()

    with httpx.Client(base_url=base, timeout=15.0) as client:
        # Auth
        sess = client.get("/api/auth/session")
        sess.raise_for_status()
        if not sess.json().get("authenticated"):
            r = client.post("/api/auth/login", json={"password": password})
            r.raise_for_status()

        # 1. Calendars
        existing_cals = {c["name"].lower(): c for c in client.get("/api/calendars").json()}
        cal_specs = [
            ("Personal", "#5B8DEF"),
            ("Work", "#2EA89E"),
            ("Clubs", "#9A6FD6"),
        ]
        cals = {}
        for name, color in cal_specs:
            if name.lower() in existing_cals:
                cals[name] = existing_cals[name.lower()]
            else:
                r = client.post("/api/calendars", json={"name": name, "color_hex": color})
                r.raise_for_status()
                cals[name] = r.json()

        # 2. Projects
        existing_projs = {p["title"].lower(): p for p in client.get("/api/projects").json()}
        proj_specs = [
            ("Personal", "#5B8DEF"),
            ("IEEE", "#2EA89E"),
            ("CubeSat", "#9A6FD6"),
        ]
        projs = {}
        for title, color in proj_specs:
            if title.lower() in existing_projs:
                projs[title] = existing_projs[title.lower()]
            else:
                r = client.post("/api/projects", json={"title": title, "hex_color": color})
                r.raise_for_status()
                projs[title] = r.json()

        # 3. Labels
        existing_labels = {l["title"].lower(): l for l in client.get("/api/labels").json()}
        label_specs = [
            ("deep-work", "#5B8DEF"),
            ("errand", "#D99A3B"),
            ("meeting", "#9A6FD6"),
            ("waiting", "#6E7B8B"),
        ]
        lbls = {}
        for title, color in label_specs:
            if title.lower() in existing_labels:
                lbls[title] = existing_labels[title.lower()]
            else:
                r = client.post("/api/labels", json={"title": title, "hex_color": color})
                r.raise_for_status()
                lbls[title] = r.json()

        # 4. Tasks + nested subtasks
        existing_titles = {t["title"] for t in client.get("/api/tasks?include_done=true").json()}

        def add_task(title: str, project: str, **kwargs):
            if title in existing_titles:
                return None
            payload = {"title": title, "project_id": projs[project]["id"], **kwargs}
            r = client.post("/api/tasks", json=payload)
            r.raise_for_status()
            created = r.json()
            existing_titles.add(title)
            return created

        t_dune = add_task(
            "Read Dune (chapters 5–7)",
            "Personal",
            due_date=today.isoformat(),
            hex_color="#56A36E",
            priority=1,
            is_favorite=True,
            estimate_minutes=45,
        )
        t_drums = add_task(
            "Practice drums",
            "Personal",
            due_date=today.isoformat(),
            hex_color="#D99A3B",
            priority=2,
            estimate_minutes=60,
            label_ids=[lbls["deep-work"]["id"]],
        )
        if t_drums:
            for st in ["Warm up paradiddles (10m)", "Run metronome grooves (25m)"]:
                client.post(f"/api/tasks/{t_drums['id']}/subtasks", json={"title": st}).raise_for_status()

        t_ieee = add_task(
            "Finish setting up IEEE website repo",
            "IEEE",
            due_date=(today + timedelta(days=2)).isoformat(),
            hex_color="#2EA89E",
            priority=3,
            is_favorite=True,
            estimate_minutes=90,
            label_ids=[lbls["deep-work"]["id"]],
        )
        if t_ieee:
            for st in ["Configure GitHub Pages", "Push officer roster JSON", "Check mobile navbar"]:
                client.post(f"/api/tasks/{t_ieee['id']}/subtasks", json={"title": st}).raise_for_status()

        add_task(
            "Get Activation Lock cleared on MacBook",
            "Personal",
            due_date=(today - timedelta(days=1)).isoformat(),
            hex_color="#D46A7E",
            priority=4,
            label_ids=[lbls["errand"]["id"], lbls["waiting"]["id"]],
        )
        add_task(
            "Review CubeSat antenna link budget",
            "CubeSat",
            due_date=(today + timedelta(days=1)).isoformat(),
            hex_color="#9A6FD6",
            priority=3,
            estimate_minutes=60,
            label_ids=[lbls["deep-work"]["id"]],
        )
        add_task(
            "Order coax adapters for ground station",
            "CubeSat",
            due_date=(today + timedelta(days=4)).isoformat(),
            priority=2,
            label_ids=[lbls["errand"]["id"]],
        )
        add_task(
            "Prepare IEEE meeting slide deck",
            "IEEE",
            due_date=(today + timedelta(days=3)).isoformat(),
            priority=2,
            estimate_minutes=45,
            label_ids=[lbls["meeting"]["id"]],
        )

        # 5. Events + recurring series + linked time-block
        def iso_at(day_offset: int, hour: int, minute: int = 0) -> str:
            d = today + timedelta(days=day_offset)
            return datetime(d.year, d.month, d.day, hour, minute, tzinfo=tz).isoformat()

        existing_evs = {
            e["title"]
            for e in client.get(
                "/api/events",
                params={"start": iso_at(-2, 0), "end": iso_at(10, 23, 59), "cleanup": "false"},
            ).json()
        }

        def add_event(title: str, cal_name: str, start: str, end: str, **kwargs):
            if title in existing_evs:
                return None
            r = client.post(
                "/api/events",
                json={
                    "title": title,
                    "calendar_id": cals[cal_name]["id"],
                    "start_datetime": start,
                    "end_datetime": end,
                    **kwargs,
                },
            )
            r.raise_for_status()
            return r.json()

        add_event(
            "Morning focus block",
            "Work",
            iso_at(0, 9, 0),
            iso_at(0, 10, 30),
            rrule="FREQ=WEEKLY;BYDAY=MO,WE,FR",
            color_hex="#2EA89E",
            description="No meetings — deep engineering work.",
        )
        add_event(
            "IEEE Officer Sync",
            "Clubs",
            iso_at(0, 15, 0),
            iso_at(0, 16, 0),
            color_hex="#9A6FD6",
            location="Room 204",
        )
        add_event(
            "Grocery run",
            "Personal",
            iso_at(1, 17, 30),
            iso_at(1, 18, 30),
            color_hex="#D99A3B",
        )
        add_event(
            "Ground station test pass",
            "Clubs",
            iso_at(2, 13, 0),
            iso_at(2, 14, 30),
            color_hex="#56A36E",
            location="Roof deck",
        )

        # Link one task as a time-block on today's calendar
        if t_drums and t_drums["title"] not in existing_evs:
            client.post(
                "/api/schedule-task",
                json={
                    "task_id": t_drums["id"],
                    "start_datetime": iso_at(0, 19, 0),
                    "duration_minutes": 60,
                    "calendar_id": cals["Personal"]["id"],
                    "color_hex": "#D99A3B",
                },
            ).raise_for_status()

        if t_dune and t_dune["title"] not in existing_evs:
            client.post(
                "/api/schedule-task",
                json={
                    "task_id": t_dune["id"],
                    "start_datetime": iso_at(1, 20, 30),
                    "duration_minutes": 45,
                    "calendar_id": cals["Personal"]["id"],
                    "color_hex": "#56A36E",
                },
            ).raise_for_status()

        print("Demo data seeded successfully.")


if __name__ == "__main__":
    main()
