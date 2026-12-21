# Cadence — Verified Research & Upstream Facts

All facts below were verified directly against Docker Hub images, PyPI, npm, and upstream CLI checks on **2026-12-21**.

## 1. Pinned Docker Images

### Radicale — `tomsquest/docker-radicale:3.9.3.1`
- **Digest:** `sha256:8f25c3b88ec5993184590434d3c13f6c9f9717be96e386aa3b50b4feca8487d1`
- **Radicale Version:** `3.9.3` (Alpine Linux)
- **Exposed Port:** `5232/tcp`
- **Default Cmd:** `/venv/bin/radicale --config /config/config`
- **Volumes:** `/config` (config, rights, users), `/data` (flat `.ics` collections under `/data/collections`)
- **Runtime UID/GID:** `2999:2999` (`TAKE_FILE_OWNERSHIP=true`)
- **Built-in Healthcheck:** `curl --fail http://localhost:5232 || exit 1`
- **Quirks / Notes:**
  - Supports `htpasswd_encryption = bcrypt` out of the box.
  - Supports `rights` `type = from_file` with regex rules. In Radicale 3.9.x, uppercase `R`/`W` apply to root/principal paths and **lowercase `r`/`w`** apply to calendar collections/items (e.g. `collection = ^{user}/[^/]+$` needs `permissions = rw` for `MKCALENDAR`/`PUT`/`DELETE`, and `r` for partner read-only).
  - Returns `DAV:getctag` (`http://calendarserver.org/ns/:getctag`) on `PROPFIND` for lightweight change detection.

### Vikunja — `vikunja/vikunja:2.9.1` (`latest` verified)
- **Digest:** `sha256:16a1048ae97df4a591b5f58e7481445c96a1fbc66bf63c0d76533259612f200a`
- **Version:** `v2.9.1` (Go `go1.27.5`, built `2026-12-18`)
- **Exposed Port:** `3456/tcp`
- **Default Env:**
  - `VIKUNJA_SERVICE_ROOTPATH=/app/vikunja/`
  - `VIKUNJA_DATABASE_PATH=/db/vikunja.db`
  - `GODEBUG=multipathtcp=0`
- **Runtime User:** UID `1000`
- **SQLite Storage:** Built-in SQLite (no Postgres/MariaDB). Bind mount `./data/vikunja:/db` persists `vikunja.db`. Also `./data/vikunja-files:/app/vikunja/files` for attachments.
- **Image Quirk (Scratch/Distroless):** No `sh`, `wget`, or `curl` inside the container. Use the built-in healthcheck subcommand: `["CMD", "/app/vikunja/vikunja", "healthcheck"]`.
- **Env Quirk:** `VIKUNJA_SERVICE_JWTSECRET` is deprecated in v2.9.1 in favor of `VIKUNJA_SERVICE_SECRET` (compose maps `.env`'s `VIKUNJA_SERVICE_JWTSECRET` into `VIKUNJA_SERVICE_SECRET`).
- **REST API v1 Quirks:**
  - Vikunja API v1 uses **`PUT`** to *create* resources (`PUT /api/v1/tokens`, `PUT /api/v1/projects`, `PUT /api/v1/projects/{id}/tasks`) and **`POST`** to *update* them (`POST /api/v1/tasks/{id}`).
  - In Vikunja v2.9.1, list tasks with **`GET /api/v1/tasks`** (not `/api/v1/tasks/all`, which returns `400 Bad Request`).
  - Health / version endpoint: `GET /api/v1/info` returns HTTP `200` with JSON metadata.
  - Auth login for bootstrap: `POST /api/v1/login` (`{"username", "password"}`) returns JWT; registration endpoint `POST /api/v1/register` (disabled via `VIKUNJA_SERVICE_ENABLEREGISTRATION=false` after bootstrap).
  - API tokens: Created via `PUT /api/v1/tokens` with explicit `permissions` dict; passed as `Authorization: Bearer <token>`.
  - CalDAV support for optional iOS Reminders/2Do sync enabled via `VIKUNJA_SERVICE_ENABLECALDAV=true`.

## 2. Verified Python Backend Versions (PyPI, 2026-12-21)
- `fastapi`: `0.168.3`
- `uvicorn`: `0.58.0`
- `fastmcp`: `4.2.10` (supports `FastMCP("Cadence", stateless_http=True, json_response=True)` and ASGI mount)
- `caldav`: `3.7.0`
- `icalendar`: `7.3.3`
- `recurring-ical-events`: `3.10.3`
- `httpx`: `0.29.0`
- `pydantic-settings`: `2.16.4`
- `bcrypt`: `5.1.0`
- `ruff`: `0.17.8`
- `pytest`: `9.2.0`
- `pytest-asyncio`: `1.5.0`

> Note: When pinning in `backend/pyproject.toml`, we will use compatible minor/major ranges and verify `caldav` + `icalendar` + `recurring-ical-events` + `fastmcp` interoperability against live containers in Milestones 2–3.

## 3. Verified Frontend Versions (npm, 2026-12-21)
- `react`: `19.3.1` (we'll verify peer deps with `@fullcalendar/react@6.1.22` during `npm install`; pin compatible React version if needed)
- `vite`: `8.4.5`
- `@fullcalendar/react`: `6.1.22` (**MIT**, pinned to match plugins — note `7.2.0` exists separately and must NOT be mixed with `6.1.22` plugins)
- `@fullcalendar/daygrid`: `6.1.22` (**MIT**)
- `@fullcalendar/timegrid`: `6.1.22` (**MIT**)
- `@fullcalendar/interaction`: `6.1.22` (**MIT** — provides `Draggable`, drag-drop, resize, select)
- `lucide-react`: `1.94.0`

## 4. Calendar UI Library Evaluation Summary
See [DECISIONS.md](DECISIONS.md) ADR-001 for the full comparison of **FullCalendar (MIT core)** vs **Schedule-X (MIT core)**.
