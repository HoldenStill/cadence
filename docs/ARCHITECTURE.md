# Cadence — Architecture

## 1. Container Topology (3-Container BFF Stack)

```text
Browser (React/Vite SPA) ──[HTTPS / Cookie]──► cadence-app (:8000)
Hermes Agent (MCP Client) ─[HTTP /mcp + Bearer]─► cadence-app (:8000)
iOS Apple Calendar / Partner ──[CalDAV Basic Auth]──► radicale (:5232)
iOS Reminders / 2Do (opt.) ──[CalDAV]──► vikunja (:3456)

Docker bridge network: cadence_net
  radicale    (tomsquest/docker-radicale:3.9.3.1)   mem_limit: 128m   ./data/radicale -> /data
  vikunja     (vikunja/vikunja:2.9.1)               mem_limit: 192m   ./data/vikunja  -> /db
  cadence-app (multi-stage Node 24 -> Py 3.13-slim) mem_limit: 256m   ./data/cadence  -> /data
```

- All host ports bind via `${BIND_ADDR:-127.0.0.1}:<host>:<container>` — **never `0.0.0.0`** in production `docker-compose.yml`.
- Browser **never** communicates directly with `radicale` or `vikunja`.

## 2. SQLite Sidecar Overlay Schema (`WAL` Mode)

Stored at `CADENCE_DB_PATH` (`/data/cadence.db` inside container):

- **`task_event_links`**
  - `id INTEGER PRIMARY KEY AUTOINCREMENT`
  - `vikunja_task_id INTEGER NOT NULL`
  - `radicale_event_uid TEXT NOT NULL`
  - `calendar_id TEXT NOT NULL`
  - `link_type TEXT NOT NULL CHECK (link_type IN ('time_block', 'deadline', 'related'))`
  - `created_at TEXT NOT NULL`
  - `UNIQUE(vikunja_task_id, radicale_event_uid, link_type)`
- **`event_metadata`**
  - `radicale_event_uid TEXT PRIMARY KEY`
  - `color_hex TEXT` (best-effort mirrored to `.ics` `COLOR` property per RFC 7986)
  - `icon TEXT`
  - `notes_md TEXT`
  - `updated_at TEXT NOT NULL`
- **`caldav_cache`**
  - `calendar_url TEXT PRIMARY KEY`
  - `ctag TEXT NOT NULL`
  - `display_name TEXT`
  - `color_hex TEXT`
  - `events_json TEXT NOT NULL` (cached raw `VCALENDAR` strings keyed by UID/href)
  - `updated_at TEXT NOT NULL`
- **`ui_settings`**
  - `key TEXT PRIMARY KEY`
  - `value_json TEXT NOT NULL`
  - `updated_at TEXT NOT NULL`

## 3. Caching & Lazy Orphan Cleanup

1. **CTag-Aware Reads:** `caldav_client` issues a lightweight `PROPFIND` for `getctag`. On cache hit, `recurring-ical-events` expands directly from `caldav_cache.events_json` without re-fetching `.ics` blobs. On mismatch, only the changed calendar is re-fetched and re-stored.
2. **Lazy Orphan Cleanup:** During schedule/overview or task-list syncs (when upstream calls succeed cleanly), `sync_service` prunes `task_event_links` and `event_metadata` rows whose `radicale_event_uid` no longer exists in Radicale or whose `vikunja_task_id` no longer exists in Vikunja.

## 4. Auth Boundaries

| Route Prefix | Auth Mechanism | Bypassable by `CADENCE_AUTH_BYPASS`? |
| :--- | :--- | :--- |
| `GET /api/health` | Public (returns status only, no secrets) | N/A |
| `POST /api/auth/login` | `CADENCE_UI_PASSWORD` (constant-time compare) → HMAC-SHA256 HttpOnly cookie (`SameSite=Lax`, `Secure` via `CADENCE_COOKIE_SECURE`) | N/A |
| `/api/*` | Valid session cookie | Yes (only when `CADENCE_AUTH_BYPASS=true`) |
| `/mcp` | `Authorization: Bearer <CADENCE_MCP_TOKEN>` (constant-time compare) | **NO** — always enforced |
| Static SPA (`/*`) | Public shell (`LoginScreen` shown if unauthenticated) | N/A |

## 5. Nginx Proxy Manager Subdomain Routing

Point Nginx Proxy Manager at `<LAN_OR_TAILSCALE_IP>` (matching `BIND_ADDR` in `.env`):

| Subdomain | Forward Host:Port | Notes |
| :--- | :--- | :--- |
| `cadence.example.com` | `<BIND_ADDR>:8000` | Enable WebSockets/HTTP2; Force SSL; `CADENCE_COOKIE_SECURE=true` |
| `dav.example.com` | `<BIND_ADDR>:5232` | CalDAV endpoint for iOS Calendar & partner read-only sync; Force SSL |
| `tasks.example.com` | `<BIND_ADDR>:3456` | Optional direct Vikunja UI & iOS Reminders CalDAV; Force SSL |
