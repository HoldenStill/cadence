"""Bootstrap local .env, Radicale htpasswd/rights, and Vikunja API token.

Usage:
  1. Generate .env and Radicale config files (before first `docker compose up -d`):
       python scripts/bootstrap_env.py --init
  2. Create Vikunja bootstrap user & long-lived API token (once Vikunja is healthy):
       python scripts/bootstrap_env.py --bootstrap-vikunja
"""

from __future__ import annotations

import argparse
import json
import os
import secrets
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ENV_PATH = ROOT / ".env"
RADICALE_DIR = ROOT / "config" / "radicale"


def parse_env(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.exists():
        return values
    for line in path.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        k, v = stripped.split("=", 1)
        values[k.strip()] = v.strip()
    return values


def update_env_values(path: Path, updates: dict[str, str]) -> None:
    lines = path.read_text(encoding="utf-8").splitlines()
    seen: set[str] = set()
    new_lines: list[str] = []
    for line in lines:
        stripped = line.strip()
        if stripped and not stripped.startswith("#") and "=" in stripped:
            key = stripped.split("=", 1)[0].strip()
            if key in updates:
                new_lines.append(f"{key}={updates[key]}")
                seen.add(key)
                continue
        new_lines.append(line)
    for key, val in updates.items():
        if key not in seen:
            new_lines.append(f"{key}={val}")
    path.write_text("\n".join(new_lines) + "\n", encoding="utf-8")


def hash_password(password: str) -> str:
    import bcrypt

    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt(rounds=10)).decode("utf-8")


def init_files() -> None:
    for d in ("data/radicale", "data/vikunja", "data/vikunja-files", "data/cadence"):
        (ROOT / d).mkdir(parents=True, exist_ok=True)

    if not ENV_PATH.exists():
        example = (ROOT / ".env.example").read_text(encoding="utf-8")
        ENV_PATH.write_text(example, encoding="utf-8")
        updates = {
            "CADENCE_UI_PASSWORD": secrets.token_urlsafe(18),
            "CADENCE_SESSION_SECRET": secrets.token_urlsafe(32),
            "CADENCE_COOKIE_SECURE": "false",
            "CADENCE_MCP_TOKEN": secrets.token_urlsafe(32),
            "RADICALE_PASSWORD": secrets.token_urlsafe(18),
            "RADICALE_PARTNER_PASSWORD": secrets.token_urlsafe(18),
            "VIKUNJA_SERVICE_JWTSECRET": secrets.token_urlsafe(32),
            "VIKUNJA_BOOTSTRAP_PASSWORD": secrets.token_urlsafe(18),
            # Temporarily true for first-run bootstrap, flipped back to false by --bootstrap-vikunja
            "VIKUNJA_SERVICE_ENABLEREGISTRATION": "true",
        }
        update_env_values(ENV_PATH, updates)
        print(f"Created {ENV_PATH} with generated secrets.")
    else:
        print(f"Using existing {ENV_PATH}.")

    env = parse_env(ENV_PATH)
    primary_user = env.get("RADICALE_USER", "primary")
    primary_pw = env["RADICALE_PASSWORD"]
    partner_user = env.get("RADICALE_PARTNER_USER", "partner")
    partner_pw = env["RADICALE_PARTNER_PASSWORD"]
    shared_cal = env.get("RADICALE_SHARED_CALENDAR", "shared")

    users_file = RADICALE_DIR / "users"
    users_file.write_text(
        f"{primary_user}:{hash_password(primary_pw)}\n"
        f"{partner_user}:{hash_password(partner_pw)}\n",
        encoding="utf-8",
    )
    print(f"Wrote bcrypt htpasswd file to {users_file}.")

    rights_template = (RADICALE_DIR / "rights.template").read_text(encoding="utf-8")
    rights_rendered = (
        rights_template.replace("{PRIMARY_USER}", primary_user)
        .replace("{PARTNER_USER}", partner_user)
        .replace("{SHARED_CALENDAR}", shared_cal)
    )
    rights_file = RADICALE_DIR / "rights"
    rights_file.write_text(rights_rendered, encoding="utf-8")
    print(f"Wrote Radicale rights file to {rights_file}.")


def _http_json(
    method: str,
    url: str,
    body: dict | None = None,
    token: str | None = None,
) -> tuple[int, dict]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError:
            parsed = {"raw": raw}
        return exc.code, parsed


def bootstrap_vikunja() -> None:
    env = parse_env(ENV_PATH)
    bind = env.get("BIND_ADDR", "127.0.0.1")
    port = env.get("VIKUNJA_PORT", "3456")
    base = f"http://{bind}:{port}/api/v1"

    username = env.get("VIKUNJA_BOOTSTRAP_USER", "cadence")
    email = env.get("VIKUNJA_BOOTSTRAP_EMAIL", "cadence@example.local")
    password = env["VIKUNJA_BOOTSTRAP_PASSWORD"]

    # 1. Try login first; if that fails, register user.
    status, login_resp = _http_json(
        "POST",
        f"{base}/login",
        {"username": username, "password": password, "long_token": True},
    )
    if status != 200 or "token" not in login_resp:
        reg_status, reg_resp = _http_json(
            "POST",
            f"{base}/register",
            {"username": username, "email": email, "password": password},
        )
        if reg_status not in (200, 201):
            print(f"ERROR: Vikunja register failed ({reg_status}): {reg_resp}", file=sys.stderr)
            sys.exit(1)
        print(f"Registered Vikunja user '{username}'.")
        status, login_resp = _http_json(
            "POST",
            f"{base}/login",
            {"username": username, "password": password, "long_token": True},
        )
        if status != 200 or "token" not in login_resp:
            print(f"ERROR: Vikunja login failed ({status}): {login_resp}", file=sys.stderr)
            sys.exit(1)

    jwt = login_resp["token"]

    # 2. Check existing API token in .env first.
    existing_token = env.get("VIKUNJA_API_TOKEN", "")
    if existing_token and not existing_token.startswith("change-me"):
        check_status, _ = _http_json("GET", f"{base}/projects", token=existing_token)
        if check_status == 200:
            print("Existing VIKUNJA_API_TOKEN is valid; keeping it.")
            update_env_values(ENV_PATH, {"VIKUNJA_SERVICE_ENABLEREGISTRATION": "false"})
            return

    # 3. Create a long-lived API token with full task/project/label/view/relation permissions.
    # Vikunja v1 API uses PUT to create resources.
    from datetime import UTC, datetime, timedelta

    expires = (datetime.now(UTC) + timedelta(days=3650)).strftime("%Y-%m-%dT%H:%M:%SZ")
    token_payload = {
        "title": "cadence-bff",
        "expires_at": expires,
        "permissions": {
            "projects": ["read_all", "create", "update", "delete", "read_one"],
            "projects_views": ["read_all", "create", "update", "delete", "read_one"],
            "projects_views_tasks": ["read_all", "create", "update", "delete"],
            "tasks": ["read_all", "create", "update", "delete", "read_one"],
            "labels": ["read_all", "create", "update", "delete", "read_one"],
            "tasks_labels": ["create", "delete", "read_all"],
            "tasks_relations": ["create", "delete", "read_all"],
        },
    }
    tok_status, tok_resp = _http_json("PUT", f"{base}/tokens", token_payload, token=jwt)
    if tok_status not in (200, 201) or "token" not in tok_resp:
        routes_status, routes = _http_json("GET", f"{base}/routes", token=jwt)
        if routes_status == 200 and isinstance(routes, dict):
            wanted = [
                k
                for k in routes.keys()
                if any(x in k for x in ("project", "task", "label", "bucket", "view", "relation"))
            ]
            perms = {k: list(routes[k].keys()) for k in wanted if isinstance(routes[k], dict)}
            tok_status, tok_resp = _http_json(
                "PUT",
                f"{base}/tokens",
                {"title": "cadence-bff", "expires_at": expires, "permissions": perms},
                token=jwt,
            )
    if tok_status not in (200, 201) or "token" not in tok_resp:
        print(f"ERROR: Could not create Vikunja API token ({tok_status}): {tok_resp}", file=sys.stderr)
        sys.exit(1)

    update_env_values(
        ENV_PATH,
        {
            "VIKUNJA_API_TOKEN": tok_resp["token"],
            "VIKUNJA_SERVICE_ENABLEREGISTRATION": "false",
        },
    )
    print("Created VIKUNJA_API_TOKEN and set VIKUNJA_SERVICE_ENABLEREGISTRATION=false in .env.")


def main() -> None:
    parser = argparse.ArgumentParser(description="Bootstrap Cadence local environment")
    parser.add_argument("--init", action="store_true", help="Generate .env and Radicale config files")
    parser.add_argument(
        "--bootstrap-vikunja",
        action="store_true",
        help="Register Vikunja bootstrap user and create API token",
    )
    args = parser.parse_args()
    if not args.init and not args.bootstrap_vikunja:
        parser.print_help()
        sys.exit(1)
    if args.init:
        init_files()
    if args.bootstrap_vikunja:
        bootstrap_vikunja()


if __name__ == "__main__":
    main()
