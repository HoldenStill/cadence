# Cadence

**Cadence** is a lightweight, self-hosted unified calendar and task management web application with a built-in stateless Streamable HTTP MCP server (`/mcp`) for Hermes Agent.

## Architecture

Cadence runs as a **3-container Docker Compose stack** following the Backend-for-Frontend (BFF) pattern:

| Container | Role | Storage | Memory Cap |
| :--- | :--- | :--- | :--- |
| **`radicale`** | Untouched upstream CalDAV server (`tomsquest/docker-radicale:3.9.3.1`) for iOS Apple Calendar & partner read-only sharing | Flat `.ics` files (`./data/radicale`) | `128m` |
| **`vikunja`** | Untouched upstream task manager (`vikunja/vikunja:2.9.1`) with optional iOS Reminders/2Do CalDAV | SQLite (`./data/vikunja/vikunja.db`) | `192m` |
| **`cadence-app`** | Custom FastAPI + Uvicorn (`--workers 1`) + FastMCP (`/mcp`) + compiled React/Vite SPA (`dist/`) | SQLite WAL overlay (`./data/cadence/cadence.db`) | `256m` |

The browser never talks directly to Radicale or Vikunja. All host ports bind to `${BIND_ADDR:-127.0.0.1}` (never `0.0.0.0`).

---

## Quick Start

### 1. Generate `.env` and Radicale auth files
```bash
uv run --no-project --with bcrypt python scripts/bootstrap_env.py --init
```
This creates `.env` (with generated random secrets), `config/radicale/users` (bcrypt hashes), and `config/radicale/rights` (owner RW + partner read-only sharing).

### 2. Start Radicale & Vikunja and bootstrap Vikunja API token
```bash
docker compose up -d radicale vikunja --wait
python scripts/bootstrap_env.py --bootstrap-vikunja
```
`--bootstrap-vikunja` registers the initial user, creates a long-lived `VIKUNJA_API_TOKEN`, writes it into `.env`, and sets `VIKUNJA_SERVICE_ENABLEREGISTRATION=false`.

### 3. Build and start the full 3-container stack
```bash
docker compose up -d --build --wait
docker compose ps
```
Open `http://127.0.0.1:8000` and sign in with `CADENCE_UI_PASSWORD` from `.env`.

> **Production HTTPS:** Set `CADENCE_COOKIE_SECURE=true` in `.env` once placed behind TLS in Nginx Proxy Manager.

---

## Nginx Proxy Manager Subdomain Routing

All ports bind to `BIND_ADDR` (default `127.0.0.1`). If Nginx Proxy Manager runs on a separate host or connects over Tailscale, set `BIND_ADDR=<lan-or-tailscale-ip>` in `.env` and recreate the stack (`docker compose up -d`).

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

### Partner — Read-Only Shared Calendar Subscription
1. **Settings → Apps → Calendar → Calendar Accounts → Add Account → Other → Add CalDAV Account**.
2. **Server:** `dav.example.com/primary/shared/` (adjust `primary` and `shared` to match `RADICALE_USER` and `RADICALE_SHARED_CALENDAR`).
3. **User Name:** value of `RADICALE_PARTNER_USER` (default `partner`)
4. **Password:** value of `RADICALE_PARTNER_PASSWORD`
5. Radicale enforces read-only (`r`) permissions on the shared calendar — write attempts are rejected with HTTP `403`.

### Optional — iOS Reminders / 2Do via Vikunja CalDAV
Point your CalDAV tasks client at `https://tasks.example.com/dav/` with your Vikunja username and password (enabled via `VIKUNJA_SERVICE_ENABLECALDAV=true`).

---

## Hermes Agent MCP Configuration

Cadence exposes a **stateless Streamable HTTP MCP server** at `/mcp` with 12 typed tools:

`get_schedule_overview`, `list_calendars`, `create_event`, `update_event`, `delete_event`, `find_free_slots`, `list_tasks`, `create_task`, `update_task`, `complete_task`, `schedule_task`, `link_task_to_event`.

`/mcp` **always** enforces `Authorization: Bearer <CADENCE_MCP_TOKEN>`, even if `CADENCE_AUTH_BYPASS=true` is enabled for reverse-proxy SSO.

Example MCP client config snippet for Hermes Agent:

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

- `D` / `W` / `M` — Day / Week / Month view
- `T` — Jump to Today
- `[` / `]` — Previous / Next period
- `N` — New event
- `Cmd/Ctrl + K` — Command palette (search events, tasks, quick actions)
- `Esc` — Close drawer or modal

---

## Development & Verification

```bash
# Milestone 1: Live Radicale & Vikunja smoke test
python scripts/smoke_infra.py

# Milestone 2 & 3: Backend lint + live integration & MCP tests
cd backend
uv run ruff check src tests
uv run pytest tests/ -v

# Milestone 4: Frontend type-check, lint, and production build
cd ../frontend
npx tsc --noEmit && npm run lint && npm run build
```

## Documentation Index
- [`docs/GOALS.md`](docs/GOALS.md) — Immutable goals, constraints & non-goals
- [`docs/RESEARCH.md`](docs/RESEARCH.md) — Verified image digests, ports, API quirks & versions
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — Topology, SQLite WAL schema, auth boundaries & NPM guide
- [`docs/DECISIONS.md`](docs/DECISIONS.md) — Architecture Decision Records (ADRs)
- [`docs/PROGRESS.md`](docs/PROGRESS.md) — Milestone verification log & container RAM stats
