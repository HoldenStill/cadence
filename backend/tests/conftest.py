"""Shared fixtures for live Radicale + Vikunja integration tests."""

from __future__ import annotations

import os
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient

ROOT = Path(__file__).resolve().parents[2]


def _load_dotenv() -> None:
    env_path = ROOT / ".env"
    if not env_path.exists():
        return
    for line in env_path.read_text(encoding="utf-8").splitlines():
        s = line.strip()
        if not s or s.startswith("#") or "=" not in s:
            continue
        k, v = s.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip())


_load_dotenv()

# Override internal Docker hostnames to localhost for host-run pytest against live containers
_bind = os.environ.get("BIND_ADDR", "127.0.0.1")
os.environ["RADICALE_URL"] = f"http://{_bind}:{os.environ.get('RADICALE_PORT', '5232')}"
os.environ["VIKUNJA_URL"] = f"http://{_bind}:{os.environ.get('VIKUNJA_PORT', '3456')}/api/v1"
os.environ["CADENCE_COOKIE_SECURE"] = "false"


@pytest.fixture
def temp_db_path(tmp_path: Path) -> str:
    return str(tmp_path / "cadence_test.db")


@pytest.fixture
async def live_app(temp_db_path: str):
    os.environ["CADENCE_DB_PATH"] = temp_db_path
    os.environ["CADENCE_AUTH_BYPASS"] = "false"
    from cadence.config import get_settings

    get_settings.cache_clear()
    from cadence.main import create_app

    app = create_app()
    async with app.router.lifespan_context(app):
        yield app
    get_settings.cache_clear()


@pytest.fixture
async def authed_client(live_app):
    transport = ASGITransport(app=live_app)
    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        pw = os.environ["CADENCE_UI_PASSWORD"]
        resp = await client.post("/api/auth/login", json={"password": pw})
        assert resp.status_code == 200, resp.text
        yield client


@pytest.fixture
async def anon_client(live_app):
    transport = ASGITransport(app=live_app)
    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        yield client
