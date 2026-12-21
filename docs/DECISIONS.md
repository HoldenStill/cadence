# Cadence — Architecture Decision Records (ADRs)

## ADR-001: React Calendar Library — FullCalendar (MIT Core) vs. Schedule-X
- **Status:** Accepted (2026-12-21)
- **Context:** Cadence requires Day/Week/Month calendar views, drag-and-drop external task scheduling from a sidebar onto time slots, drag-to-move/resize, custom event content (color bar, completion checkbox, progress badge), and crisp dark/light theming — all strictly open-source without paid plugins.
- **Options Considered:**
  1. **FullCalendar (`@fullcalendar/react`, `daygrid`, `timegrid`, `interaction` pinned at `6.1.22` — MIT):** Battle-tested `Draggable` API for external task drops (`eventReceive`), reliable `timeGridDay`/`timeGridWeek`/`dayGridMonth`, full `eventContent` React rendering, `nowIndicator`, complete CSS variable customization. Zero paid dependencies needed for any v1 feature.
  2. **Schedule-X (MIT core):** Sleek modern aesthetic out of the box, but external drag-and-drop from a task sidebar and several interactive behaviors require custom pointer/HTML5 glue or paid premium plugins.
- **Decision:** Use **FullCalendar 6.1.22 MIT core** styled with custom Amie/Linear-inspired CSS design tokens (`--bg-canvas: #0F1216`, `--bg-surface: #161B22`, `--accent-primary: #5B8DEF`, `tabular-nums`).

## ADR-002: Sidecar SQLite WAL Overlay
- **Status:** Accepted
- **Context:** Radicale stores flat `.ics` files and Vikunja stores tasks in its own SQLite DB. Neither natively models cross-system `task ↔ event` links, custom icons/notes overlays, or `CTag` read caching.
- **Decision:** Keep both upstream containers untouched and store all cross-system overlay state (`task_event_links`, `event_metadata`, `caldav_cache`, `ui_settings`) in a single local SQLite database in `WAL` mode inside `cadence-app` (`./data/cadence/cadence.db`).

## ADR-003: Stateless Streamable HTTP MCP Server (`/mcp`)
- **Status:** Accepted
- **Context:** Hermes Agent connects remotely over HTTP. Stateful SSE/session affinity adds failure modes behind reverse proxies and restarts.
- **Decision:** Mount **FastMCP** (`stateless_http=True, json_response=True`) at `/mcp` inside the single FastAPI/Uvicorn (`--workers 1`) process, exposing exactly **12 typed, high-leverage tools**. Always protect `/mcp` with constant-time Bearer token auth (`CADENCE_MCP_TOKEN`).

## ADR-004: Auth Boundaries & Port Binding
- **Status:** Accepted
- **Context:** The stack runs behind Nginx Proxy Manager on a private LAN or Tailscale IP.
- **Decision:** Bind container ports to `${BIND_ADDR:-127.0.0.1}` (never `0.0.0.0`). Use single-user `CADENCE_UI_PASSWORD` + HMAC-SHA256 HttpOnly cookie with configurable `CADENCE_COOKIE_SECURE` (`true` prod, `false` local HTTP dev/E2E). Even if `CADENCE_AUTH_BYPASS=true` is enabled for upstream SSO, `/mcp` strictly enforces Bearer auth.

## ADR-005: Recurrence Edit/Delete Scopes (`all`, `single`, `following`)
- **Status:** Accepted
- **Context:** Recurring calendar events must interoperate cleanly with iOS Apple Calendar over CalDAV and support all three standard edit/delete scopes (`all`, `single`, `following`).
- **Decision:** Use `icalendar` and `recurring-ical-events` (zero hand-rolled `RRULE` parsing):
  - `all`: update/delete master `VEVENT` (clearing superseded `RECURRENCE-ID` overrides).
  - `single`: delete appends `EXDATE` (and removes any override for that timestamp); edit writes/replaces a `RECURRENCE-ID` override `VEVENT` inside the same `.ics` resource.
  - `following`: truncate master `RRULE` with `UNTIL` set just prior to the target occurrence (UTC for datetimes, previous `DATE` for all-day), drop overrides on/after that timestamp, and on edit create a new series `VEVENT` (new `UID`) starting at the target occurrence.

## ADR-006: Symmetric Task ↔ Event Completion & Guided Deletion
- **Status:** Accepted
- **Context:** An event can have 1+ linked tasks (e.g. a deep-work block covering two checklist items).
- **Decision:**
  - Checking off **all** tasks linked to an event dims/marks the event block `all_done` (partial completion renders e.g. `1/2`). Toggling the event's checkbox marks all linked tasks done/open.
  - Deleting a linked event prompts to optionally delete linked task(s) (default: keep tasks / unschedule only).
  - Deleting a linked task prompts to optionally delete linked event(s) with an easy default skip (keep calendar history).
