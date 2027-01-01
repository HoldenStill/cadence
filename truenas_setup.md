# Deploying Cadence on TrueNAS SCALE (Zero `git clone`)

This guide deploys the full 3-container **Cadence** stack (`radicale`, `vikunja`, `cadence-app`) on **TrueNAS SCALE** using the pre-built **GHCR Docker image** — no repo clone and no on-server build required.

Includes instructions for **both**:
- **Option A:** TrueNAS Docker Compose Custom App (*Install via YAML* / Dockge) — **recommended**
- **Option B:** TrueNAS **Custom App UI Form** (field-by-field)

> [!NOTE]
> Total idle RAM across all 3 containers is **~147 MiB** (`radicale: 128m`, `vikunja: 192m`, `cadence-app: 256m` caps). All state lives in flat `.ics` files and SQLite databases — ideal for ZFS snapshots.

---

## Step 0 — Publishing the GHCR Image (Release-Only CI)

Docker builds on GitHub Actions (`.github/workflows/docker-publish.yml`) are **release-only** — routine pushes to `main` are skipped. The public image is already published at:

```text
ghcr.io/holdenstill/cadence:latest
```

To build and publish a new release image yourself, tag a release with `python scripts/release.py X.Y.Z --only docker` (or trigger **Actions → Publish Cadence Docker Image → Run workflow** manually).

- **If using a private fork/package:** Either change the package visibility to Public (GitHub → Packages → `cadence` → Package settings → Change visibility) **or** run `docker login ghcr.io` on TrueNAS with a GitHub PAT (`read:packages` scope).

---

## Step 1 — Create ZFS Directories & Radicale Config Files

From the **TrueNAS Shell** (SSH or *System → Shell*):

```bash
BASE=/mnt/tank/apps/cadence
mkdir -p "$BASE/config/radicale" \
         "$BASE/data/radicale" \
         "$BASE/data/vikunja" \
         "$BASE/data/vikunja-files" \
         "$BASE/data/cadence"

# Match container UID/GID ownership
chown -R 2999:2999 "$BASE/data/radicale"
chown -R 1000:1000 "$BASE/data/vikunja" "$BASE/data/vikunja-files"
chown -R 1001:1001 "$BASE/data/cadence"
```

> [!TIP]
> On ZFS, if you create separate datasets for `data/vikunja` and `data/cadence`, set **Record Size = 16K** (or `8K`) to match SQLite page sizes and avoid write amplification.

### Create the 3 tiny Radicale config files manually

#### 1. `$BASE/config/radicale/config`
```bash
cat <<'EOF' > "$BASE/config/radicale/config"
[server]
hosts = 0.0.0.0:5232

[auth]
type = htpasswd
htpasswd_filename = /config/users
htpasswd_encryption = bcrypt
delay = 0.5

[rights]
type = from_file
file = /config/rights

[storage]
filesystem_folder = /data/collections

[logging]
level = info
EOF
```

#### 2. `$BASE/config/radicale/rights`
```bash
cat <<'EOF' > "$BASE/config/radicale/rights"
[owner-root]
user = ^primary$
collection = ^$
permissions = R

[owner-principal]
user = ^primary$
collection = ^primary$
permissions = RW

[owner-collections]
user = ^primary$
collection = ^primary/[^/]+$
permissions = rw

[partner-root]
user = ^partner$
collection = ^$
permissions = R

[partner-shared-read]
user = ^partner$
collection = ^primary/shared$
permissions = r

[partner-own-principal]
user = ^partner$
collection = ^partner$
permissions = RW

[partner-own-collections]
user = ^partner$
collection = ^partner/[^/]+$
permissions = rw
EOF
```

#### 3. `$BASE/config/radicale/users` (bcrypt hashes)
Generate hashes using Radicale's own container (zero host dependencies!):

```bash
PRIMARY_PW='REPLACE_PRIMARY_PASSWORD'
PARTNER_PW='REPLACE_PARTNER_PASSWORD'

docker run --rm tomsquest/docker-radicale:3.9.3.1 \
  /venv/bin/python -c "import bcrypt; print('primary:' + bcrypt.hashpw(b'$PRIMARY_PW', bcrypt.gensalt()).decode()); print('partner:' + bcrypt.hashpw(b'$PARTNER_PW', bcrypt.gensalt()).decode())" \
  > "$BASE/config/radicale/users"
```

### Generate your Cadence secrets (save these somewhere safe)
```bash
python3 -c "import secrets; [print(f'{k}={secrets.token_urlsafe(24)}') for k in ['CADENCE_UI_PASSWORD','CADENCE_SESSION_SECRET','CADENCE_MCP_TOKEN','VIKUNJA_SERVICE_JWTSECRET']]"
```

---

## Step 2A — Option A: Docker Compose Custom App (*Install via YAML* / Dockge)

1. In TrueNAS Web UI go to **Apps → Discover Apps → ⋮ → Install via YAML** (or create a stack in **Dockge**).
2. Paste the contents of [`docker-compose.truenas.yml`](file:///c:/Users/Holden/source/repos/cadence/docker-compose.truenas.yml) (it already points to `ghcr.io/holdenstill/cadence:latest`).
3. Set your environment values (either by replacing `${...}` inline or adding a `.env` file in Dockge):
   - `BIND_ADDR`: your TrueNAS LAN IP or Tailscale IP (do **not** use `0.0.0.0`)
   - `CADENCE_BASE_DIR`: `/mnt/tank/apps/cadence`
   - `CADENCE_TIMEZONE`: `America/Chicago`
   - `CADENCE_COOKIE_SECURE`: `false` initially (flip to `true` after NPM HTTPS is working)
   - `VIKUNJA_SERVICE_ENABLEREGISTRATION`: `true` initially (flip to `false` right after Step 3!)
   - `VIKUNJA_API_TOKEN`: leave as `pending` for first start, then fill in from Step 3 and redeploy
5. Click **Install / Deploy**.

---

## Step 2B — Option B: TrueNAS Custom App UI Form

Because TrueNAS's **Custom App** form defines one primary container per app, create **three small Custom Apps** (or deploy `radicale` + `vikunja` + `cadence-app` sharing one Docker bridge network):

> [!IMPORTANT]
> **Networking note for the UI Form:** For `cadence-app` to reach `http://radicale:5232` and `http://vikunja:3456/api/v1` by hostname, either put them on the same custom Docker network OR point `RADICALE_URL` / `VIKUNJA_URL` at `http://<TRUENAS_BIND_ADDR>:5232` and `http://<TRUENAS_BIND_ADDR>:3456/api/v1`. Using Option A (YAML) automatically creates `cadence_net` for you.

### Custom App 1: `cadence-radicale`
| UI Form Field | Value |
| :--- | :--- |
| **Application Name** | `cadence-radicale` |
| **Image Repository** | `tomsquest/docker-radicale` |
| **Image Tag** | `3.9.3.1` |
| **Environment Variables** | `TZ=America/Chicago`, `TAKE_FILE_OWNERSHIP=true` |
| **Port Forwarding** | Container `5232` → Host `5232` (TCP, bind IP `<BIND_ADDR>` if supported) |
| **Storage — Host Path 1** | `/mnt/tank/apps/cadence/config/radicale` → `/config` (**Read Only**) |
| **Storage — Host Path 2** | `/mnt/tank/apps/cadence/data/radicale` → `/data` |
| **Resources — Memory Limit** | `128` MiB |

### Custom App 2: `cadence-vikunja`
| UI Form Field | Value |
| :--- | :--- |
| **Application Name** | `cadence-vikunja` |
| **Image Repository** | `vikunja/vikunja` |
| **Image Tag** | `2.9.1` |
| **Environment Variables** | `TZ=America/Chicago`<br>`VIKUNJA_DATABASE_TYPE=sqlite`<br>`VIKUNJA_DATABASE_PATH=/db/vikunja.db`<br>`VIKUNJA_SERVICE_SECRET=<generated>`<br>`VIKUNJA_SERVICE_PUBLICURL=https://tasks.example.com`<br>`VIKUNJA_SERVICE_ENABLEREGISTRATION=true` *(flip to `false` after Step 3)*<br>`VIKUNJA_SERVICE_ENABLECALDAV=true` |
| **Port Forwarding** | Container `3456` → Host `3456` (TCP) |
| **Storage — Host Path 1** | `/mnt/tank/apps/cadence/data/vikunja` → `/db` |
| **Storage — Host Path 2** | `/mnt/tank/apps/cadence/data/vikunja-files` → `/app/vikunja/files` |
| **User / Group** | `1000` / `1000` |
| **Resources — Memory Limit** | `192` MiB |

### Custom App 3: `cadence-app`
| UI Form Field | Value |
| :--- | :--- |
| **Application Name** | `cadence-app` |
| **Image Repository** | `ghcr.io/holdenstill/cadence` |
| **Image Tag** | `latest` |
| **Environment Variables** | `TZ=America/Chicago`<br>`CADENCE_TIMEZONE=America/Chicago`<br>`CADENCE_CLOCK_FORMAT=12h`<br>`CADENCE_WEEK_START=0`<br>`CADENCE_UI_PASSWORD=<generated>`<br>`CADENCE_SESSION_SECRET=<generated>`<br>`CADENCE_COOKIE_SECURE=false` *(flip to `true` after HTTPS)*<br>`CADENCE_AUTH_BYPASS=false`<br>`CADENCE_MCP_TOKEN=<generated>`<br>`RADICALE_URL=http://<radicale-host>:5232`<br>`RADICALE_USER=primary`<br>`RADICALE_PASSWORD=<PRIMARY_PW>`<br>`RADICALE_SHARED_CALENDAR=shared`<br>`VIKUNJA_URL=http://<vikunja-host>:3456/api/v1`<br>`VIKUNJA_API_TOKEN=<from-step-3>`<br>`CADENCE_DB_PATH=/data/cadence.db` |
| **Port Forwarding** | Container `8000` → Host `8000` (TCP) |
| **Storage — Host Path** | `/mnt/tank/apps/cadence/data/cadence` → `/data` |
| **User / Group** | `1001` / `1001` |
| **Resources — Memory Limit** | `256` MiB |

---

## Step 3 — One-Time Vikunja User & API Token Setup (No Script Needed)

1. Open `http://<BIND_ADDR>:3456` in your browser and register your user account.
2. Go to **Avatar → Settings → API Tokens → Create a token**:
   - **Title:** `cadence-bff`
   - **Expiration:** 10 years (or your preference)
   - **Permissions** — check **all actions** for:
     - `projects`
     - `projects_views` (required for Kanban board columns)
     - `projects_views_tasks` (required for dragging cards between columns)
     - `tasks`
     - `labels`
     - `tasks_labels`
     - `tasks_relations` (required for subtasks)
3. Copy the generated token into `VIKUNJA_API_TOKEN` on `cadence-app`.
4. **Lock down registration:** Change `VIKUNJA_SERVICE_ENABLEREGISTRATION` to `false` on `cadence-vikunja` and redeploy both `vikunja` and `cadence-app`.

---

## Step 4 — Nginx Proxy Manager, iOS CalDAV & Hermes MCP

### Nginx Proxy Manager Proxy Hosts
Point each Proxy Host at your TrueNAS `BIND_ADDR` (LAN or Tailscale IP):

| Subdomain | Forward Scheme | Forward Host | Port | Options |
| :--- | :--- | :--- | :--- | :--- |
| `cadence.example.com` | `http` | `<BIND_ADDR>` | `8000` | Force SSL, HTTP/2; then set `CADENCE_COOKIE_SECURE=true` |
| `dav.example.com` | `http` | `<BIND_ADDR>` | `5232` | Force SSL (iOS Calendar & partner read-only) |
| `tasks.example.com` | `http` | `<BIND_ADDR>` | `3456` | Force SSL (optional Vikunja UI & Reminders CalDAV) |

### iOS Apple Calendar
- **Primary (RW):** *Add CalDAV Account* → Server `dav.example.com`, user `primary`, password `<PRIMARY_PW>`.
- **Partner (RO):** *Add CalDAV Account* → Server `dav.example.com/primary/shared/`, user `partner`, password `<PARTNER_PW>`.

### Hermes Agent MCP Config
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
Note: `/mcp/` **always** enforces `CADENCE_MCP_TOKEN` even if `CADENCE_AUTH_BYPASS=true` is enabled.

---

## Step 5 — Verify, Backup & Update

- **Health check:** `curl -sf http://<BIND_ADDR>:8000/api/health` → `{"status":"ok","radicale":true,"vikunja":true,"sqlite":true}`
- **ZFS Snapshots:** Enable a **Periodic Snapshot Task** on `tank/apps/cadence/data` (hourly/daily).
- **Updating `cadence-app`:** After publishing a new Docker release tag (`docker-vX.Y.Z` or `vX.Y.Z`, or running **Actions → Publish Cadence Docker Image** manually) and waiting for the workflow to finish, click **Update / Pull Image** on `cadence-app` in TrueNAS or Dockge. (Pushes to `main` alone do not rebuild the image.)
