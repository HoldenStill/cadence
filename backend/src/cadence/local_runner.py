"""Entrypoint used by the optional Cadence Desktop Local Backend pack.

Dispatches three modes inside a single PyInstaller bundle so desktop users do
not need Docker or two separate Python runtimes:
  - ``--mode api``               Runs FastAPI + Uvicorn (127.0.0.1 loopback)
  - ``--mode radicale``          Runs Radicale CalDAV server with provided config
  - ``--mode bootstrap-vikunja`` Creates the initial Vikunja user and prints an API token
"""

from __future__ import annotations

import argparse
import sys
import time

import httpx


def _bootstrap_vikunja(base_url: str, username: str, email: str, password: str) -> str:
    url = base_url.rstrip("/")
    deadline = time.time() + 25.0
    client = httpx.Client(timeout=5.0)
    try:
        while time.time() < deadline:
            try:
                if client.get(f"{url}/info").status_code == 200:
                    break
            except Exception:
                pass
            time.sleep(0.35)

        # Register (ignore if user already exists)
        reg = client.post(
            f"{url}/register",
            json={"username": username, "email": email, "password": password},
        )
        if reg.status_code not in (200, 201, 400, 409):
            raise RuntimeError(f"Vikunja register failed: {reg.status_code} {reg.text}")

        login = client.post(f"{url}/login", json={"username": username, "password": password})
        login.raise_for_status()
        jwt = login.json().get("token")
        if not jwt:
            raise RuntimeError("Vikunja login did not return JWT token")

        tok_resp = client.put(
            f"{url}/tokens",
            headers={"Authorization": f"Bearer {jwt}"},
            json={
                "title": "cadence-desktop-local",
                "permissions": {
                    "projects": ["read_all", "create", "update", "delete", "read_one"],
                    "tasks": ["read_all", "create", "update", "delete", "read_one"],
                    "labels": ["read_all", "create", "update", "delete", "read_one"],
                    "labels_tasks": ["create", "delete", "read_all"],
                    "tasks_relations": ["create", "delete", "read_all"],
                    "buckets": ["read_all", "create", "update", "delete"],
                    "views": ["read_all", "create", "update", "delete"],
                },
            },
        )
        tok_resp.raise_for_status()
        token = tok_resp.json().get("token")
        if not token:
            raise RuntimeError("Vikunja token creation did not return token string")
        return str(token)
    finally:
        client.close()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Cadence local backend runner")
    parser.add_argument("--mode", choices=["api", "radicale", "bootstrap-vikunja"], required=True)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--config", default="")
    parser.add_argument("--vikunja-url", default="http://127.0.0.1:3456/api/v1")
    parser.add_argument("--username", default="cadence")
    parser.add_argument("--email", default="cadence@local.invalid")
    parser.add_argument("--password", default="")
    args = parser.parse_args(argv)

    if args.mode == "api":
        import uvicorn

        uvicorn.run(
            "cadence.main:app",
            host=args.host,
            port=args.port,
            workers=1,
            log_level="warning",
        )
        return 0

    if args.mode == "radicale":
        from radicale import __main__ as radicale_main

        sys.argv = ["radicale", "--config", args.config]
        radicale_main.run()
        return 0

    if args.mode == "bootstrap-vikunja":
        token = _bootstrap_vikunja(args.vikunja_url, args.username, args.email, args.password)
        sys.stdout.write(token)
        sys.stdout.flush()
        return 0

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
