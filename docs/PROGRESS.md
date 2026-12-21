# Cadence — Milestone Progress

| Milestone | Status | Commit | Notes / Verification |
| :--- | :--- | :--- | :--- |
| **M0 — Repo Setup & Verified Research** | VERIFIED | `af42264` | Git initialized on `main`, `.gitignore`, `.env.example`, all 5 `docs/*.md` populated with live-verified image digests, ports, PyPI & npm versions. |
| **M1 — Infrastructure & Upstream Backends** | VERIFIED | `01e35c3` | Radicale 3.9.3.1 + Vikunja 2.9.1 healthy; native Vikunja healthcheck; Radicale 3.9.x `R/W/r/w` rights verified; `scripts/smoke_infra.py` passed 100% (401, RW, partner 403, Vikunja info/SQLite/task CRUD). |
| **M2 — FastAPI BFF, Adapters & SQLite Overlay** | VERIFIED | `5f06129` | `ruff check` + `ruff format --check` clean; 9/9 `pytest` passed against live Radicale & Vikunja (DST spring-forward/fall-back, `EXDATE`, `all`/`single`/`following`, `COLOR` `.ics` mirror, `CTag` cache hit & OOB invalidation, atomic `schedule_task`, symmetric completion, OOB orphan cleanup, 401/200 auth). |
| **M3 — Streamable HTTP MCP Server (`/mcp`)** | VERIFIED | `f377cdf` | FastMCP stateless Streamable HTTP mounted at `/mcp` with 12 typed tools; Bearer auth enforced even with `CADENCE_AUTH_BYPASS=true` (401); `tools/list` schema check + full E2E agent sequence passed 2/2. |
| **M4 — Unified React/Vite Frontend & E2E Tests** | VERIFIED | (pending commit) | `tsc --noEmit`, `eslint --max-warnings=0`, and `vite build` clean (2.58s); live `/browser` E2E passed 8/8 (0 console errors, 0 bad network responses across 50 requests, login, Day/Week/Month, Dark/Light, task & recurring colored event reload persistence, drag-and-drop time-blocking, symmetric completion dimming, 390×844 mobile zero overflow, cleanup verified). |
| **M5 — Production Packaging, Hardening & Docs** | TODO | — | Multi-stage Dockerfile, 3-container compose, full suite re-run, `docker stats`, `README.md`. |

## Environment Verification Log
- Docker `29.10.1`, Compose `v5.8.1`, Python `3.13.15`, `uv 0.13.17`, Node `v24.11.0`, npm `11.9.0`.
- Pulled `tomsquest/docker-radicale:3.9.3.1` (`sha256:8f25c3b88ec5993184590434d3c13f6c9f9717be96e386aa3b50b4feca8487d1`).
- Pulled `vikunja/vikunja:2.9.1` (`sha256:16a1048ae97df4a591b5f58e7481445c96a1fbc66bf63c0d76533259612f200a`).
