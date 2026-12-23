# Cadence

[![Latest Release](https://img.shields.io/github/v/release/holdenstill/cadence?label=Desktop%20Release)](https://github.com/holdenstill/cadence/releases/latest)
[![Download Desktop](https://img.shields.io/badge/Downloads-Windows%20%7C%20macOS%20%7C%20Linux-5b8def)](https://github.com/holdenstill/cadence/releases/latest)

> [!IMPORTANT]
> **Disclaimer:** This project was built almost entirely with **Google Antigravity** (AI-assisted development, architecture, testing, and iteration). Review security, configuration, and generated code before exposing it to the public internet.

**Cadence** is a lightweight, self-hosted unified **calendar, task manager, and MCP planner** wrapped in a single Backend-for-Frontend (BFF) web app — plus an optional lightweight **cross-platform desktop client** (Windows, macOS, Linux). It pairs untouched upstream **Radicale** (CalDAV) and **Vikunja** (SQLite tasks) with a custom **FastAPI + React/Vite** workspace and a built-in **Streamable HTTP MCP server (`/mcp`)** for AI agents such as Hermes Agent.

> **Desktop App Downloads:** Grab the latest Windows (`.exe` / `.msi`), macOS (`.dmg`), and Linux (`.AppImage` / `.deb`) installers from [**GitHub Releases**](https://github.com/holdenstill/cadence/releases/latest). The app ships client-only (~5 MB, ~50–120 MB RAM open / ~5–10 MB closed to tray) with offline SQLite cache + write queue and an **opt-in Local Backend** pack under **Settings → Desktop & Server**.

---

## Features

### Unified Calendar & Full Tasks Suite
- **Two-mode desktop workspace:** Switch seamlessly between **Calendar** (Day / Week / Month via FullCalendar with a collapsible task sidebar) and the full **Tasks** suite (Smart Lists, Projects, Labels, List & Kanban board views).
- **Signature time-blocking workflow:** Drag any task from the sidebar straight onto a calendar time slot to create a linked CalDAV event with symmetric completion badges and quick unlink/delete controls.
- **Deeper task management:** Nested hierarchical subtasks (**Tree** or **Flat** view with parent inheritance & parent pill in the inspector), native per-task colors, priorities, favorites, time estimates, recurring tasks, drag-to-project, and persistent Vikunja Kanban bucket ordering.
- **Recurrence & metadata:** Full `RFC 5545` `RRULE` builder with human-readable previews, `all` / `single` / `following` edit & delete scopes, per-event colors (mirrored to `.ics` `COLOR`), private overlay notes, and calendar create/edit/delete management.
- **Right-click context menus:** Quick edit, duplicate, complete, star, schedule, recolor, move to calendar/project, and delete actions for both events and tasks.

### Dynamic Read-Only Share Feeds
- Generate consolidated, token-protected read-only `.ics` subscription feeds (`/share/<token>.ics`) directly from the UI.
- Pick exactly which calendars to include, assign per-calendar privacy overrides (**full details** or **busy only**), toggle feeds on/off, and rotate tokens anytime.

### Ergonomics, Themes & Performance
- **6 paired Dark/Light presets** (*Slate*, *Forest*, *Sand*, *Nord*, *Espresso*, *Rosewood*) plus a **custom accent color picker** with automatic contrast adjustment.
- **Docked right-hand inspector pane** on desktop (no dimming backdrop—click directly between tasks and events) and slide-over sheet on mobile (`<= 768px`).
- **Tasteful animations** powered by `motion` with a dedicated **Motion** toggle (`System` / `Full` / `Reduced`), **URL hash + `localStorage` view persistence**, and `Cmd/Ctrl + K` command palette.
- **Fast, responsive BFF:** Persistent HTTP/CalDAV connection pooling, single `PROPFIND Depth: 1` calendar discovery, `CTag`-aware caching, throttled orphan cleanup, instant optimistic UI updates with rollback, and a local snapshot cache to eliminate blank flashes on reload.
- **Tabbed Settings:** *Appearance · Calendar · Tasks · Data & Sync · Shortcuts* — including **Force Cadence timezone** (prevents UTC-spoofing browsers from shifting local times), working hours highlight, default event duration/calendar/project, **Sync now & prune orphans**, and **Clear local cache**.

---

## Architecture

Cadence runs as a **3-container Docker Compose stack** following the Backend-for-Frontend (BFF) pattern:

| Container | Role | Storage | Memory Cap |
| :--- | :--- | :--- | :--- |
| **`radicale`** | Untouched upstream CalDAV server (`tomsquest/docker-radicale:3.9.3.1`) for iOS Apple Calendar & partner read-only sharing | Flat `.ics` files (`./data/radicale`) | `128m` |
| **`vikunja`** | Untouched upstream task manager (`vikunja/vikunja:2.9.1`) with optional iOS Reminders / 2Do CalDAV | SQLite (`./data/vikunja/vikunja.db`) | `192m` |
| **`cadence-app`** | Custom FastAPI + Uvicorn (`--workers 1`) + FastMCP (`/mcp`) + compiled React/Vite SPA (`dist/`) | SQLite WAL overlay (`./data/cadence/cadence.db`) | `256m` |

- The browser **never** communicates directly with Radicale or Vikunja.
- All host ports bind to `${BIND_ADDR:-127.0.0.1}` (never `0.0.0.0`) by default.
- Prebuilt container images are published via GitHub Actions to `ghcr.io/holdenstill/cadence:latest`.

---

## Quick Start

### Option A: Local Docker Compose

1. **Generate `.env` and Radicale auth files:**
   ```bash
   uv run --no-project --with bcrypt python scripts/bootstrap_env.py --init
   ```
   This creates `.env` (random secrets), `config/radicale/users` (bcrypt hashes), and `config/radicale/rights` (owner RW + partner read-only sharing).

2. **Start Radicale & Vikunja and bootstrap the Vikunja API token:**
   ```bash
   docker compose up -d radicale vikunja --wait
   python scripts/bootstrap_env.py --bootstrap-vikunja
   ```
   This registers the initial user, mints a scoped `VIKUNJA_API_TOKEN`, writes it into `.env`, and disables public registration (`VIKUNJA_SERVICE_ENABLEREGISTRATION=false`).

3. **Build and launch the full 3-container stack:**
   ```bash
   docker compose up -d --build --wait
   docker compose ps
   ```
   Open `http://127.0.0.1:8000` and sign in with `CADENCE_UI_PASSWORD` from `.env`.

4. *(Optional)* **Preload sample tasks, subtasks, calendars, events, and time-blocks:**
   ```bash
   backend\.venv\Scripts\python.exe scripts\seed_demo_data.py
   # Or with uv:
   uv run --no-project --with httpx --with tzdata python scripts/seed_demo_data.py
   ```

> **Production HTTPS:** Set `CADENCE_COOKIE_SECURE=true` in `.env` once placed behind TLS in Nginx Proxy Manager.

### Option B: TrueNAS SCALE / Prebuilt GHCR Image

See [`truenas_setup.md`](truenas_setup.md) and [`docker-compose.truenas.yml`](docker-compose.truenas.yml) for step-by-step deployment using `ghcr.io/holdenstill/cadence:latest` (no local git clone required).

---

## Nginx Proxy Manager Subdomain Routing

All ports bind to `BIND_ADDR` (default `127.0.0.1`). If Nginx Proxy Manager connects from another host or over Tailscale, set `BIND_ADDR=<lan-or-tailscale-ip>` in `.env` and recreate the stack.

| Subdomain | Forward Scheme | Forward Host:Port | Notes |
| :--- | :--- | :--- | :--- |
| `cadence.example.com` | `http` | `<BIND_ADDR>:8000` | Enable **Force SSL** and **HTTP/2**; set `CADENCE_COOKIE_SECURE=true` |
| `dav.example.com` | `http` | `<BIND_ADDR>:5232` | Enable **Force SSL**; CalDAV endpoint for iOS Calendar & partner |
| `tasks.example.com` | `http` | `<BIND_ADDR>:3456` | Enable **Force SSL**; optional direct Vikunja UI & iOS Reminders CalDAV |

---

## iOS Apple Calendar & Reminders Setup

### Primary User — iOS Apple Calendar (Two-Way Sync)
1. **Settings → Apps → Calendar → Calendar Accounts → Add Account → Other → Add CalDAV Account**.
2. **Server:** `dav.example.com`
3. **User Name:** value of `RADICALE_USER` (default `primary`)
4. **Password:** value of `RADICALE_PASSWORD`
5. Save and ensure **Calendars** is enabled. All Radicale calendars appear automatically and stay in two-way sync with Cadence.

> **Note on iOS sync latency:** Radicale does not support Apple Push Notification service (APNs). iOS fetches changes according to **Settings → Calendar → Accounts → Fetch New Data** (e.g., every 15 minutes) or when you pull to refresh / reopen Calendar.

### Partner — Read-Only Shared Calendar
- **Dynamic consolidated feed (recommended):** Create a feed under **Settings → Data & Sync → Manage shared read-only feeds**, choose calendars and per-calendar privacy (`full` / `busy`), and subscribe to the generated `/share/<token>.ics` URL on iOS (**Add Subscribed Calendar**).
- **Direct Radicale CalDAV account:** Point **Add CalDAV Account** at `dav.example.com/primary/shared/` using `RADICALE_PARTNER_USER` / `RADICALE_PARTNER_PASSWORD`. Radicale enforces read-only (`r`) permissions and rejects writes with HTTP `403`.

### Optional — iOS Reminders / 2Do via Vikunja CalDAV
Point your CalDAV tasks client at `https://tasks.example.com/dav/` with your Vikunja username and a Vikunja CalDAV token (enabled via `VIKUNJA_SERVICE_ENABLECALDAV=true`).

---

## Hermes Agent MCP Server (`/mcp`)

Cadence exposes a **stateless Streamable HTTP MCP server** at `/mcp` with **22 typed tools**. `/mcp` **always** enforces constant-time `Authorization: Bearer <CADENCE_MCP_TOKEN>` authentication, even when `CADENCE_AUTH_BYPASS=true` is enabled for reverse-proxy SSO.

| Category | Tools |
| :--- | :--- |
| **Schedule & Availability** | `get_schedule_overview`, `find_free_slots` |
| **Calendars** | `list_calendars`, `create_calendar`, `update_calendar`, `delete_calendar` |
| **Events** | `create_event`, `update_event`, `delete_event` |
| **Projects & Labels** | `list_projects`, `create_project`, `list_labels`, `manage_task_label` |
| **Tasks & Subtasks** | `list_tasks`, `create_task`, `update_task`, `create_subtask`, `complete_task`, `delete_task` |
| **Task ↔ Event Linking** | `schedule_task`, `link_task_to_event`, `unlink_task_from_event` |

Example MCP client snippet for Hermes Agent:

```json
{
  "mcpServers": {
    "cadence": {
      "transport": "streamable-http",
      "url": "https://cadence.example.com/mcp/",
      "headers": {
        "Authorization": "Bearer YOUR_CADENCE_MCP_TOKEN"
      }
    }
  }
}
```

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `1` / `2` | Switch between **Calendar** and **Tasks** workspaces |
| `D` / `W` / `M` | Day / Week / Month calendar view |
| `T` | Jump to Today |
| `[` / `]` | Previous / Next period |
| `N` | New event |
| `Cmd / Ctrl + K` | Command palette (search events, tasks, quick actions) |
| `Esc` | Close inspector, context menu, or modal |

---

## Development & Verification

```bash
# Infrastructure smoke test against live Radicale & Vikunja
python scripts/smoke_infra.py

# Backend lint & test suite
cd backend
uv run ruff check src tests
uv run pytest tests/ -v

# Frontend type-check, lint, and production build
cd ../frontend
npx tsc --noEmit && npm run lint && npm run build
```

## Releases & CI/CD

Docker image publishing and desktop releases are decoupled so routine web/mobile fixes update `ghcr.io/holdenstill/cadence:latest` without triggering expensive desktop matrix builds.

| Action | Docker (`ghcr.io/...:latest`) | Desktop Installers | Local Backend Packs |
| :--- | :--- | :--- | :--- |
| Push to `main` touching `backend/**` or `frontend/**` | **Auto-builds `:latest`** | Skipped | Skipped |
| Push to `main` touching docs / `desktop/` / CI only | Skipped | Skipped | Skipped |
| Push to `main` with `[skip ci]` | Skipped | Skipped | Skipped |
| Push a `v*` tag (`python scripts/release.py X.Y.Z`) | Builds `:latest` + `:X.Y.Z` | Builds & publishes | Builds & attaches |
| **Actions → Release Cadence Desktop → Run workflow** | — | Toggle `build_desktop` | Toggle `build_backend_packs` |
| **Actions → Publish Cadence Docker Image → Run workflow** | Builds (toggle `tag_latest`) | — | — |

- Use `gh workflow run docker-publish.yml --ref main` to rebuild the Docker image on demand.
- Uncheck `build_backend_packs` when running a UI-only desktop build manually to skip the 4 PyInstaller pack runners.

## Documentation Index
- [`truenas_setup.md`](truenas_setup.md) — TrueNAS SCALE deployment guide (Compose YAML & Custom App UI)
- [`docs/GOALS.md`](docs/GOALS.md) — Core goals, constraints & non-goals
- [`docs/RESEARCH.md`](docs/RESEARCH.md) — Verified image tags, ports, API quirks & versions
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — Topology, SQLite WAL schema, auth boundaries & NPM guide
- [`docs/DECISIONS.md`](docs/DECISIONS.md) — Architecture Decision Records (ADRs)
- [`docs/PROGRESS.md`](docs/PROGRESS.md) — Milestone verification log & container RAM stats

## License
Released under the [MIT License](LICENSE).
