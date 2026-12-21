# Cadence — Milestone Progress

| Milestone | Status | Commit | Notes / Verification |
| :--- | :--- | :--- | :--- |
| **M0 — Repo Setup & Verified Research** | VERIFIED | (initial commit) | Git initialized on `main`, `.gitignore`, `.env.example`, all 5 `docs/*.md` populated with live-verified image digests, ports, PyPI & npm versions. |
| **M1 — Infrastructure & Upstream Backends** | TODO | — | Radicale + Vikunja compose, rights template, bootstrap, `smoke_infra.py`. |
| **M2 — FastAPI BFF, Adapters & SQLite Overlay** | TODO | — | WAL overlay, CTag cache, RRULE/DST/`all`/`single`/`following`, orphan cleanup, live `pytest`. |
| **M3 — Streamable HTTP MCP Server (`/mcp`)** | TODO | — | FastMCP stateless 12 tools, Bearer auth, live MCP E2E tests. |
| **M4 — Unified React/Vite Frontend & E2E Tests** | TODO | — | FullCalendar MIT dark/light UI, drag-drop, shortcuts, `/browser` E2E verification. |
| **M5 — Production Packaging, Hardening & Docs** | TODO | — | Multi-stage Dockerfile, 3-container compose, full suite re-run, `docker stats`, `README.md`. |

## Environment Verification Log
- Docker `29.10.1`, Compose `v5.8.1`, Python `3.13.15`, `uv 0.13.17`, Node `v24.11.0`, npm `11.9.0`.
- Pulled `tomsquest/docker-radicale:3.9.3.1` (`sha256:8f25c3b88ec5993184590434d3c13f6c9f9717be96e386aa3b50b4feca8487d1`).
- Pulled `vikunja/vikunja:2.9.1` (`sha256:16a1048ae97df4a591b5f58e7481445c96a1fbc66bf63c0d76533259612f200a`).
