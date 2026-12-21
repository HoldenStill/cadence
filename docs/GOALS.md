# Cadence — Goals, Constraints & Non-Goals

> This file is immutable working memory capturing the project brief and locked-in `/grill-me` decisions.

## Core Goal
Build **Cadence**, a lightweight, self-hosted unified calendar and task management web application with a built-in stateless Streamable HTTP MCP server (`/mcp`) for Hermes Agent.

## Architecture: 3-Container Docker Compose Stack (BFF Pattern)
1. **`radicale`** — Untouched upstream Radicale container storing flat `.ics` files. Handles native two-way iOS Apple Calendar sync and read-only partner sharing (`dav.example.com`). Resource cap: `mem_limit: 128m`.
2. **`vikunja`** — Untouched upstream Vikunja container using **SQLite** (no Postgres/MariaDB). Handles projects/lists, tasks, subtasks, priorities, labels, recurring tasks, and optional iOS Reminders/2Do CalDAV sync (`tasks.example.com`). Resource cap: `mem_limit: 192m`.
3. **`cadence-app`** — Single container running Python **FastAPI** + **Uvicorn (`--workers 1`)** + **FastMCP** (stateless Streamable HTTP mounted at `/mcp`) + local **SQLite (WAL mode)**. Serves compiled React + TypeScript + Vite static bundle (`dist/`). Resource cap: `mem_limit: 256m`.

- **Total idle RAM budget:** Under ~200 MB across all 3 containers.
- **Browser isolation:** Browser NEVER talks directly to Radicale or Vikunja.
- **Port binding:** `${BIND_ADDR:-127.0.0.1}:<host>:<container>` — never `0.0.0.0` in production.

## Locked-In `/grill-me` Decisions
- **Reverse proxy & exposure:** Ports bind to `${BIND_ADDR:-127.0.0.1}` so Nginx Proxy Manager can connect via local LAN or Tailscale IP when configured in `.env`.
- **Calendars & sharing (v1):** Multiple color-coded, toggleable Radicale calendars for the primary user + read-only partner sharing via Radicale `rights` file. External `.ics` URL subscriptions deferred to post-v1.
- **Auth boundaries:** Single-user UI session auth (`CADENCE_UI_PASSWORD` + signed HttpOnly cookie), `CADENCE_COOKIE_SECURE` configurable (`true` prod, `false` local HTTP dev/tests), optional `CADENCE_AUTH_BYPASS=true` for reverse-proxy SSO. `/mcp` **always** enforces `Authorization: Bearer <CADENCE_MCP_TOKEN>` via constant-time comparison even when bypass is enabled.
- **Calendar UI & theme:** **FullCalendar MIT core** (`@fullcalendar/react`, `daygrid`, `timegrid`, `interaction`) styled with custom CSS design tokens, dark-first default with Light toggle.
- **Vikunja auth & bootstrap:** Long-lived `VIKUNJA_API_TOKEN` in `.env` + automated bootstrap script for fresh dev/test stacks (registration disabled after init).
- **Task ↔ Event semantics:**
  - *Completion symmetry:* Checking off **all** tasks linked to an event dims its related event block (partial shows progress badge, e.g., `1/2`), and checking off an event toggles all linked tasks done/open.
  - *Guided deletion:* Deleting a linked event offers to also delete its linked task(s) (default: keep tasks / unschedule only). Deleting a linked task offers to also delete its linked event(s), defaulting easily to skipping event deletion (keep calendar history).
- **MCP surface:** **12 typed tools** (within 8–12 target) over stateless Streamable HTTP at `/mcp`. Project IDs/names surfaced in `list_tasks` and `get_schedule_overview`.
- **Recurring event edit/delete:** Full RFC 5545 support for all 3 scopes in v1: `all` (whole series), `single` (`EXDATE` delete / `RECURRENCE-ID` override edit), and `following` (`UNTIL` truncation + split series).
- **Locale defaults:** `CADENCE_TIMEZONE=America/Chicago`, 12-hour clock, Sunday week start (all user-toggleable in UI settings).

## Strict Non-Goals
- Do NOT write a custom CalDAV server or hand-roll `RFC 5545` `RRULE` parsers (`caldav`, `icalendar`, `recurring-ical-events`).
- Do NOT add Redis, PostgreSQL, MariaDB, Celery, or message brokers.
- Do NOT bind raw container ports to `0.0.0.0` in production `docker-compose.yml`.
- Do NOT expose 40+ granular MCP tools (strictly 8–12 high-leverage tools).

## Autonomous Safety & Circuit Breaker Protocol
- Every milestone is gated by hardened automated verification against live upstream containers (zero skipped tests, zero mocked upstream backends).
- Circuit breaker: If the *same* specific error blocks a milestone after **5 distinct fix attempts**, revert uncommitted changes to the last green milestone commit, write a post-mortem in `docs/BLOCKERS.md`, and halt cleanly.
