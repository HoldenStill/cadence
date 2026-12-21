"""Milestone 1 live infrastructure smoke test for Radicale & Vikunja.

Verifies:
1. Radicale rejects invalid credentials (401).
2. Radicale allows primary user PROPFIND, MKCOL (shared calendar if missing), PUT, GET, DELETE.
3. Radicale allows partner user read-only PROPFIND/GET on shared calendar and blocks PUT (403).
4. Vikunja GET /api/v1/info returns 200.
5. Vikunja SQLite database file exists in ./data/vikunja.
6. Vikunja API token creates, fetches, and deletes a test task (cleaning up afterwards).
"""

from __future__ import annotations

import base64
import json
import sys
import urllib.error
import urllib.request
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def load_env() -> dict[str, str]:
    values: dict[str, str] = {}
    for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
        s = line.strip()
        if not s or s.startswith("#") or "=" not in s:
            continue
        k, v = s.split("=", 1)
        values[k.strip()] = v.strip()
    return values


def _basic_auth(user: str, password: str) -> str:
    raw = f"{user}:{password}".encode("utf-8")
    return "Basic " + base64.b64encode(raw).decode("ascii")


def _request(
    method: str,
    url: str,
    headers: dict[str, str] | None = None,
    body: bytes | None = None,
) -> tuple[int, bytes]:
    req = urllib.request.Request(url, data=body, headers=headers or {}, method=method)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read()


def make_test_ics(uid: str, summary: str) -> bytes:
    return (
        "BEGIN:VCALENDAR\r\n"
        "VERSION:2.0\r\n"
        "PRODID:-//Cadence//SmokeTest//EN\r\n"
        "BEGIN:VEVENT\r\n"
        f"UID:{uid}\r\n"
        "DTSTAMP:20261221T120000Z\r\n"
        "DTSTART:20261221T150000Z\r\n"
        "DTEND:20261221T160000Z\r\n"
        f"SUMMARY:{summary}\r\n"
        "END:VEVENT\r\n"
        "END:VCALENDAR\r\n"
    ).encode("utf-8")


def make_calendar_mkcol_xml(name: str, color: str = "#5B8DEF") -> bytes:
    return (
        '<?xml version="1.0" encoding="utf-8" ?>'
        '<C:mkcalendar xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" '
        'xmlns:I="http://apple.com/ns/ical/">'
        "<D:set><D:prop>"
        f"<D:displayname>{name}</D:displayname>"
        f"<I:calendar-color>{color}</I:calendar-color>"
        "<C:supported-calendar-component-set><C:comp name=\"VEVENT\"/></C:supported-calendar-component-set>"
        "</D:prop></D:set></C:mkcalendar>"
    ).encode("utf-8")


def smoke_radicale(env: dict[str, str]) -> None:
    bind = env.get("BIND_ADDR", "127.0.0.1")
    port = env.get("RADICALE_PORT", "5232")
    base = f"http://{bind}:{port}"
    primary = env["RADICALE_USER"]
    primary_pw = env["RADICALE_PASSWORD"]
    partner = env["RADICALE_PARTNER_USER"]
    partner_pw = env["RADICALE_PARTNER_PASSWORD"]
    shared = env.get("RADICALE_SHARED_CALENDAR", "shared")

    primary_headers = {"Authorization": _basic_auth(primary, primary_pw)}
    partner_headers = {"Authorization": _basic_auth(partner, partner_pw)}

    # 1. Invalid credentials rejected with 401
    code, _ = _request(
        "PROPFIND",
        f"{base}/{primary}/",
        headers={"Authorization": _basic_auth(primary, "wrong-password"), "Depth": "0"},
    )
    assert code == 401, f"Expected 401 for bad credentials, got {code}"
    print("[PASS] Radicale rejects invalid credentials (401)")

    # 2. Primary user PROPFIND on principal
    code, _ = _request(
        "PROPFIND",
        f"{base}/{primary}/",
        headers={**primary_headers, "Depth": "1"},
    )
    assert code in (200, 207), f"Expected 200/207 for primary PROPFIND, got {code}"
    print(f"[PASS] Radicale primary PROPFIND succeeded ({code})")

    # Ensure shared calendar exists for partner RO check
    shared_url = f"{base}/{primary}/{shared}/"
    check_code, _ = _request(
        "PROPFIND", shared_url, headers={**primary_headers, "Depth": "0"}
    )
    if check_code == 404:
        mk_code, mk_body = _request(
            "MKCALENDAR",
            shared_url,
            headers={**primary_headers, "Content-Type": "application/xml; charset=utf-8"},
            body=make_calendar_mkcol_xml("Shared"),
        )
        assert mk_code in (200, 201), f"MKCALENDAR failed ({mk_code}): {mk_body!r}"
        print(f"[PASS] Radicale created shared calendar '{shared}' ({mk_code})")

    # 3. Primary user PUT + GET + DELETE test .ics
    uid = f"cadence-smoke-{uuid.uuid4()}"
    event_url = f"{shared_url}{uid}.ics"
    ics = make_test_ics(uid, "Cadence Smoke Test")
    put_code, put_body = _request(
        "PUT",
        event_url,
        headers={**primary_headers, "Content-Type": "text/calendar; charset=utf-8"},
        body=ics,
    )
    assert put_code in (200, 201, 204), f"Primary PUT failed ({put_code}): {put_body!r}"

    get_code, get_body = _request("GET", event_url, headers=primary_headers)
    assert get_code == 200 and uid.encode() in get_body, f"Primary GET failed ({get_code})"

    # 4. Partner user can read shared calendar & event, CANNOT write (403)
    p_prop, _ = _request("PROPFIND", shared_url, headers={**partner_headers, "Depth": "1"})
    assert p_prop in (200, 207), f"Partner read PROPFIND failed ({p_prop})"

    p_get, _ = _request("GET", event_url, headers=partner_headers)
    assert p_get == 200, f"Partner GET shared event failed ({p_get})"

    p_put, _ = _request(
        "PUT",
        f"{shared_url}partner-forbidden-{uuid.uuid4()}.ics",
        headers={**partner_headers, "Content-Type": "text/calendar; charset=utf-8"},
        body=make_test_ics(f"forbidden-{uuid.uuid4()}", "Should Fail"),
    )
    assert p_put == 403, f"Expected 403 for partner write attempt, got {p_put}"
    print("[PASS] Radicale partner read-only allowed (200/207) and write blocked (403)")

    del_code, _ = _request("DELETE", event_url, headers=primary_headers)
    assert del_code in (200, 204), f"Primary DELETE failed ({del_code})"
    print("[PASS] Radicale primary PUT/GET/DELETE succeeded and cleaned up")


def smoke_vikunja(env: dict[str, str]) -> None:
    bind = env.get("BIND_ADDR", "127.0.0.1")
    port = env.get("VIKUNJA_PORT", "3456")
    base = f"http://{bind}:{port}/api/v1"
    token = env["VIKUNJA_API_TOKEN"]
    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
        "Accept": "application/json",
    }

    # 1. /api/v1/info returns 200
    code, body = _request("GET", f"{base}/info")
    assert code == 200, f"Vikunja /api/v1/info failed ({code}): {body!r}"
    info = json.loads(body.decode("utf-8"))
    print(f"[PASS] Vikunja /api/v1/info returned 200 (version={info.get('version')})")

    # 2. SQLite database exists in ./data/vikunja
    db_file = ROOT / "data" / "vikunja" / "vikunja.db"
    assert db_file.exists() and db_file.stat().st_size > 0, f"Missing SQLite DB at {db_file}"
    print(f"[PASS] Vikunja SQLite DB verified at {db_file} ({db_file.stat().st_size} bytes)")

    # 3. API token creates, fetches, and deletes a test task in Inbox (project 1)
    p_code, p_body = _request("GET", f"{base}/projects", headers=headers)
    assert p_code == 200, f"Vikunja GET /projects failed ({p_code}): {p_body!r}"
    projects = json.loads(p_body.decode("utf-8"))
    assert len(projects) > 0, "Expected at least one Vikunja project (Inbox)"
    inbox_id = projects[0]["id"]

    title = f"Cadence Smoke Task {uuid.uuid4()}"
    c_code, c_body = _request(
        "PUT",
        f"{base}/projects/{inbox_id}/tasks",
        headers=headers,
        body=json.dumps({"title": title}).encode("utf-8"),
    )
    assert c_code in (200, 201), f"Vikunja task create failed ({c_code}): {c_body!r}"
    task = json.loads(c_body.decode("utf-8"))
    task_id = task["id"]

    f_code, f_body = _request("GET", f"{base}/tasks/{task_id}", headers=headers)
    assert f_code == 200 and json.loads(f_body.decode("utf-8"))["title"] == title
    d_code, _ = _request("DELETE", f"{base}/tasks/{task_id}", headers=headers)
    assert d_code in (200, 204), f"Vikunja task delete failed ({d_code})"
    print(f"[PASS] Vikunja API token task create/fetch/delete succeeded (project={inbox_id}, task={task_id})")


def main() -> None:
    env = load_env()
    smoke_radicale(env)
    smoke_vikunja(env)
    print("\nALL MILESTONE 1 INFRASTRUCTURE SMOKE CHECKS PASSED.")


if __name__ == "__main__":
    try:
        main()
    except AssertionError as exc:
        print(f"\n[FAIL] {exc}", file=sys.stderr)
        sys.exit(1)
