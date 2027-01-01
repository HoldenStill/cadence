# Cadence

[![Latest Release](https://img.shields.io/github/v/release/holdenstill/cadence?label=Desktop%20Release)](https://github.com/holdenstill/cadence/releases/latest)
[![Download Desktop](https://img.shields.io/badge/Downloads-Windows%20%7C%20macOS%20%7C%20Linux-5b8def)](https://github.com/holdenstill/cadence/releases/latest)

> [!IMPORTANT]
> **Disclaimer:** This project was built almost entirely with **Google Antigravity** (AI-assisted development, architecture, testing, and iteration). Review security, configuration, and generated code before exposing it to the public internet.

**Cadence** is a lightweight, self-hosted unified **calendar, task manager, and MCP planner** wrapped in a single Backend-for-Frontend (BFF) web app — plus an optional lightweight **cross-platform desktop client** (Windows, macOS, Linux). It pairs untouched upstream **Radicale** (CalDAV) and **Vikunja** (SQLite tasks) with a custom **FastAPI + React/Vite** workspace and a built-in **Streamable HTTP MCP server (`/mcp`)** for AI agents such as Hermes Agent.

> **Desktop App Downloads:** Grab the latest Windows (`.exe` / `.msi`), macOS (`.dmg`), and Linux (`.AppImage` / `.deb`) installers from [**GitHub Releases**](https://github.com/holdenstill/cadence/releases/latest). The app ships client-only (~5 MB, ~50–120 MB RAM open / ~5–10 MB closed to tray) with offline SQLite cache + write queue and an **opt-in Local Backend** pack under **Settings → Desktop & Server**.

### Quick iOS App Install (AltStore / SideStore — Free Apple ID)

Cadence ships an isolated, sideloadable unsigned `.ipa` (`com.cadence.ios`) with an edge-to-edge `WKWebView`, native UIKit `UITabBar` (SF Symbols, automatic frosted blur / Liquid Glass on iOS 26+), native haptics, offline SQLite cache, and pre-scheduled local reminders (capped at 60 slots to respect iOS limits without requiring paid APNs push).

- **Add Source (SideStore or AltStore):** `https://raw.githubusercontent.com/HoldenStill/cadence/ios-feed/altstore-source.json`
- **Or download manually:** Grab `Cadence-unsigned.ipa` from the latest `ios-v*` (or synced `v*`) [**GitHub Release**](https://github.com/holdenstill/cadence/releases) and install with SideStore or AltStore.
- **Free Apple ID notes:** Uses **1 App ID** (no widgets/extensions in v1) and requires a 7-day refresh (wireless on-device via SideStore, or Wi-Fi via AltServer for AltStore). Allow **Local Network** permission if connecting to a LAN or Tailscale address.

### Quick Desktop Install (Linux)

Installs the latest release AppImage to `~/.local/bin/cadence` with icon and app-menu launcher (no `sudo`, no `systemd` required — works on Artix/dinit, Arch, Debian, Ubuntu, Fedora):

```sh
curl -fsSL https://raw.githubusercontent.com/HoldenStill/cadence/main/scripts/install.sh | sh
```

- On a fresh Artix/Arch machine, install runtime libraries once if needed: `sudo pacman -S --needed webkit2gtk-4.1 libayatana-appindicator libsecret`
- Prefer inspecting first? Download `scripts/install.sh`, review it, then run `sh install.sh` (pin a version with `CADENCE_VERSION=v0.1.8`).
- An AUR `PKGBUILD` template is also included at [`packaging/aur/PKGBUILD`](packaging/aur/PKGBUILD).

---

## Features

### Unified Calendar & Full Tasks Suite
- **Two-mode workspace with instant switching:** Switch instantaneously between **Calendar** (**Day / 3-Day / Week / Month / Agenda** in the desktop top bar, collapsing `3-Day` and `Agenda` into a compact `More` menu below `1200px`) and the full **Tasks** suite (Smart Lists, Projects, Labels, List & Kanban board views with Manual ordering and column rename/delete) with preserved scroll and date state.
- **Native-feeling mobile & iOS PWA:** Installable web app manifest, full-bleed PNG icons, dynamic status-bar `theme-color` syncing, and lightweight app-shell service worker. Features a 4-tab bottom bar (*Calendar · Tasks · Search · Settings*) where **Search** and **Settings** open as full-height workspace views, contextual floating **`+`** Quick Add bottom sheet, **Day / 3-Day / Month (with selected-day preview) / Agenda** views with finger-following swipe transitions, compact flat hairline-divided task rows with trailing subtask chevrons and collapsible controls, CSS Scroll Snap swipe-to-reveal **Schedule** / **Delete** actions, and a vertical collapsible **Kanban** board with touch drag handles, edge auto-scroll, and one-tap column move.
- **Signature time-blocking workflow:** Drag any task from the sidebar straight onto a calendar time slot — or click **Schedule** to open a smart free-slot popover that detects existing blocks — to create a linked CalDAV event with symmetric completion badges and quick unlink/delete controls.
- **Deeper task management:** Drag-to-make-subtask nesting (with **Tree** or **Flat** view, pending-project inheritance, and parent pill in the inspector), native per-task colors, priorities, favorites, time estimates, recurring tasks, drag-to-project, unified natural-language quick-add (`tomorrow`, `fri`, `2pm-3pm`, `~45m`, `!high`, `#Project`, `@Label`, `*`) across desktop & mobile, and persistent Vikunja Kanban bucket ordering.
- **External calendars, subscriptions & reminders:** Subscribe to read-only external `.ics`/`webcal://` feeds mirrored into Radicale (`ext-*`), run one-time `.ics` imports into writable calendars, configure multiple per-item reminders (RFC 5545 `VALARM` on events, native Vikunja reminders on tasks, optional open-tab Web Notifications on web, and native background alerts on Desktop/iOS), and export full `.zip` backups (`tasks`, `settings`, `links`, `shares`, `.ics`).
  - *Note:* Private/LAN/Tailscale `.ics` subscription URLs are blocked by default for SSRF protection; set `CADENCE_ALLOW_PRIVATE_ICS_URLS=true` only if you intentionally subscribe to internal feeds.
- **Recurrence & metadata:** Full `RFC 5545` `RRULE` builder with human-readable previews, `all` / `single` / `following` edit & delete scopes, per-event colors (mirrored to `.ics` `COLOR`), inclusive all-day editing with multi-day Agenda spanning, private overlay notes, and calendar create/edit/delete management.
- **Right-click context menus & discoverability:** Quick edit, duplicate, complete, star, schedule, recolor (8 swatches + Clear), move to calendar/project, and delete actions via right-click or row `⋮` buttons, plus a `?` shortcuts & gestures guide.

### Dynamic Read-Only Share Feeds
- Generate consolidated, token-protected read-only `.ics` subscription feeds (`/share/<token>.ics`) directly from the UI.
- Pick exactly which calendars to include, assign per-calendar privacy overrides (**full details** or **busy only**), toggle feeds on/off, and rotate tokens anytime.

### Ergonomics, Themes & Performance
- **6 paired Dark/Light presets** (*Slate*, *Forest*, *Sand*, *Nord*, *Espresso*, *Rosewood*) plus a **custom accent color picker** with automatic contrast adjustment.
- **Docked right-hand inspector pane** on desktop (no dimming backdrop—click directly between tasks and events) and slide-over sheet on mobile (`<= 768px`).
- **Tasteful animations** powered by `motion` with a dedicated **Motion** toggle (`System` / `Full` / `Reduced`), **URL hash + `localStorage` view persistence**, and `Cmd/Ctrl + K` command palette.
- **Fast, responsive BFF:** Persistent HTTP/CalDAV connection pooling, single `PROPFIND Depth: 1` calendar discovery, `CTag`-aware caching, throttled orphan cleanup, instant optimistic UI updates with rollback, and a local snapshot cache to eliminate blank flashes on reload.
- **In-workspace Settings:** *Appearance · Calendar · Tasks · Data & Sync · Shortcuts* (plus *Desktop & Server* in the desktop app) renders as a full-height workspace view on both desktop and mobile (routed at `#settings/<tab>`). Includes full IANA timezone picker, **Force Cadence timezone**, grid start hour, UI density (*Comfortable* / *Compact*), working hours highlight, default event duration/calendar/project, open-tab browser notifications, in-app password change (salted `scrypt` override with env reset), **Export backup (.zip)**, **Sync now**, and **Clear local cache**.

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

Cadence exposes a **stateless Streamable HTTP MCP server** at `/mcp` with **42 typed tools**. `/mcp` **always** enforces constant-time `Authorization: Bearer <CADENCE_MCP_TOKEN>` authentication, even when `CADENCE_AUTH_BYPASS=true` is enabled for reverse-proxy SSO.

| Category | Tools |
| :--- | :--- |
| **Schedule & Briefing** | `get_schedule_overview`, `daily_briefing`, `search`, `find_free_slots` |
| **Calendars & Subscriptions** | `list_calendars`, `create_calendar`, `update_calendar`, `delete_calendar`, `list_external_calendars`, `sync_external_calendar` |
| **Events & Import** | `list_events`, `create_event`, `update_event`, `complete_event`, `delete_event`, `import_ics` |
| **Projects & Kanban** | `list_projects`, `create_project`, `update_project`, `delete_project`, `list_kanban_buckets`, `create_project_bucket` |
| **Labels** | `list_labels`, `create_label`, `update_label`, `delete_label`, `manage_task_label` |
| **Tasks & Subtasks** | `list_tasks`, `get_task`, `create_task`, `update_task`, `create_subtask`, `set_task_parent`, `reschedule_overdue_tasks`, `complete_task`, `delete_task` |
| **Task ↔ Event Linking** | `list_links`, `schedule_task`, `link_task_to_event`, `unlink_task_from_event` |
| **Settings & Sync** | `get_settings`, `force_sync` |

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
| `D` / `3` / `W` / `M` / `A` | Day / 3-Day / Week / Month / Agenda calendar view |
| `T` | Jump to Today |
| `[` / `]` | Previous / Next period |
| `N` | New event |
| `Ctrl + Z` / `Ctrl + Y` | Undo / Redo (also `Cmd + Shift + Z`) |
| `?` | Open keyboard shortcuts & gestures guide |
| `Cmd / Ctrl + K` | Command palette (fuzzy search events, tasks, quick actions) |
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

All CI builds are **release-only** so routine pushes to `main` never trigger duplicate or unwanted builds. Each target can carry its own independent version number (`docker-v*`, `desktop-v*`, `ios-v*`), while **Desktop always stays GitHub's `Latest` release** (protecting `latest.json`, `scripts/install.sh`, and the README badge):

| Command / Trigger | Version Manifests Bumped | Docker (`ghcr.io/...`) | Desktop Installers & Packs | iOS Unsigned `.ipa` |
| :--- | :--- | :--- | :--- | :--- |
| Push to `main` | — | Skipped | Skipped | Skipped |
| `python scripts/release.py X.Y.Z --only docker` (`docker-vX.Y.Z`) | `frontend/package.json` | Builds `:latest` + `:X.Y.Z` | Skipped | Skipped |
| `python scripts/release.py X.Y.Z --only desktop` (`desktop-vX.Y.Z`) | `frontend`, `desktop`, `cadence-core` | Skipped | Publishes `vX.Y.Z` (**Latest**) | Skipped |
| `python scripts/release.py X.Y.Z --only ios` (`ios-vX.Y.Z`) | `ios/` only | Skipped | Skipped | Publishes `ios-vX.Y.Z` (`--prerelease --latest=false`) + updates `ios-feed` |
| `python scripts/release.py X.Y.Z` (`vX.Y.Z` synced) | All manifests | Builds `:latest` + `:X.Y.Z` | Publishes `vX.Y.Z` (**Latest**) | Attaches `.ipa` to `vX.Y.Z` + updates `ios-feed` |
| **Actions → Publish Cadence Docker Image → Run workflow** | — | Builds (optional `version` & `tag_latest`) | — | — |
| **Actions → Release Cadence Desktop → Run workflow** | — | — | Toggle `build_desktop` / `build_backend_packs` | — |
| **Actions → Release Cadence iOS (Unsigned IPA) → Run workflow** | — | — | — | Builds unsigned `.ipa` artifact |

- **Current independent version lines:** Docker/Desktop track `0.1.x` (`v0.1.8` / `docker-v0.1.8`), iOS tracks `0.1.x` independently (`ios-v0.1.1`). The iOS app reads its displayed version directly from `ios/package.json` at build time.
- Uncheck `build_backend_packs` when running a UI-only desktop build manually to skip the 4 PyInstaller pack runners.
- Desktop and iOS share the pure-Rust core crate (`crates/cadence-core`) via a Cargo workspace while staying independently configurable and versioned (`desktop/` vs `ios/`). The iOS UI has its own isolated Vite entry (`frontend/ios.html` → `dist-ios/`).

## Additional Guides
- [`truenas_setup.md`](truenas_setup.md) — TrueNAS SCALE deployment guide (Compose YAML & Custom App UI)
- [`scripts/install.sh`](scripts/install.sh) — Universal Linux desktop installer (AppImage + `.desktop` launcher)
- [`packaging/aur/PKGBUILD`](packaging/aur/PKGBUILD) — Arch/Artix AUR `cadence-bin` package template

## License
Released under the [MIT License](LICENSE).
