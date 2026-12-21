"""Application configuration loaded from environment variables."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # Locale defaults
    cadence_timezone: str = "America/Chicago"
    cadence_clock_format: str = "12h"
    cadence_week_start: int = 0  # 0 = Sunday, 1 = Monday

    # Auth & Security
    cadence_ui_password: str = "change-me-ui-password"
    cadence_session_secret: str = "change-me-session-secret-min-32-chars"
    cadence_cookie_secure: bool = True
    cadence_auth_bypass: bool = False
    cadence_mcp_token: str = "change-me-mcp-bearer-token"

    # Upstream Radicale CalDAV
    radicale_url: str = "http://radicale:5232"
    radicale_user: str = "primary"
    radicale_password: str = ""
    radicale_shared_calendar: str = "shared"

    # Upstream Vikunja REST API v1
    vikunja_url: str = "http://vikunja:3456/api/v1"
    vikunja_api_token: str = ""

    # SQLite overlay
    cadence_db_path: str = "./data/cadence/cadence.db"
    cadence_cache_ttl_seconds: int = 300

    # Optional override for compiled frontend dist path
    cadence_static_dir: str | None = None

    @property
    def static_dir(self) -> Path | None:
        if self.cadence_static_dir:
            p = Path(self.cadence_static_dir)
            return p if p.exists() else None
        candidates = [
            Path("/app/static"),
            Path(__file__).resolve().parents[3] / "frontend" / "dist",
        ]
        for candidate in candidates:
            if candidate.exists() and (candidate / "index.html").exists():
                return candidate
        return None


@lru_cache
def get_settings() -> Settings:
    return Settings()
