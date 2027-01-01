"""Session cookie auth for UI and constant-time Bearer token auth for /mcp."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import time

from fastapi import Depends, HTTPException, Request, Response, status
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse

from cadence.config import Settings, get_settings

SESSION_COOKIE_NAME = "cadence_session"
SESSION_TTL_SECONDS = 60 * 60 * 24 * 14  # 14 days
PASSWORD_HASH_SETTING_KEY = "ui_password_hash"
PASSWORD_VERSION_SETTING_KEY = "ui_password_version"


def hash_password(plain: str) -> str:
    """Hash a UI password using stdlib scrypt with a random 16-byte salt."""
    salt = os.urandom(16)
    n, r, p = 2**14, 8, 1
    dk = hashlib.scrypt(plain.encode("utf-8"), salt=salt, n=n, r=r, p=p, dklen=32)
    salt_b64 = base64.urlsafe_b64encode(salt).decode("ascii")
    dk_b64 = base64.urlsafe_b64encode(dk).decode("ascii")
    return f"scrypt${n}${r}${p}${salt_b64}${dk_b64}"


def verify_password_hash(plain: str, encoded: str) -> bool:
    """Verify a password against an encoded scrypt hash using constant-time comparison."""
    try:
        scheme, n_s, r_s, p_s, salt_b64, dk_b64 = encoded.split("$", 5)
        if scheme != "scrypt":
            return False
        salt = base64.urlsafe_b64decode(salt_b64.encode("ascii"))
        expected = base64.urlsafe_b64decode(dk_b64.encode("ascii"))
        actual = hashlib.scrypt(
            plain.encode("utf-8"),
            salt=salt,
            n=int(n_s),
            r=int(r_s),
            p=int(p_s),
            dklen=len(expected),
        )
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


def get_password_version(db) -> int:
    if db is None:
        return 0
    try:
        val = db.get_all_settings().get(PASSWORD_VERSION_SETTING_KEY, 0)
        return int(val or 0)
    except Exception:
        return 0


def get_password_source(db) -> str:
    if db is not None:
        stored = db.get_all_settings().get(PASSWORD_HASH_SETTING_KEY)
        if isinstance(stored, str) and stored.startswith("scrypt$"):
            return "custom"
    return "env"


def verify_effective_ui_password(provided: str, settings: Settings, db=None) -> bool:
    if db is not None:
        stored = db.get_all_settings().get(PASSWORD_HASH_SETTING_KEY)
        if isinstance(stored, str) and stored.startswith("scrypt$"):
            return verify_password_hash(provided, stored)
    return verify_ui_password(provided, settings.cadence_ui_password)


def _sign(payload_b64: str, secret: str) -> str:
    digest = hmac.new(secret.encode("utf-8"), payload_b64.encode("ascii"), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def create_session_token(
    secret: str,
    ttl_seconds: int = SESSION_TTL_SECONDS,
    pw_ver: int = 0,
) -> str:
    payload = {"sub": "owner", "exp": int(time.time()) + ttl_seconds, "pv": pw_ver}
    payload_b64 = (
        base64.urlsafe_b64encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
        .rstrip(b"=")
        .decode("ascii")
    )
    sig = _sign(payload_b64, secret)
    return f"{payload_b64}.{sig}"


def verify_session_token(
    token: str | None,
    secret: str,
    expected_pw_ver: int | None = None,
) -> bool:
    if not token or "." not in token:
        return False
    parts = token.split(".", 1)
    if len(parts) != 2:
        return False
    payload_b64, sig = parts
    expected_sig = _sign(payload_b64, secret)
    if not hmac.compare_digest(sig, expected_sig):
        return False
    try:
        padded = payload_b64 + "=" * (-len(payload_b64) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))
        if int(payload.get("exp", 0)) <= int(time.time()):
            return False
        if expected_pw_ver is not None and int(payload.get("pv", 0)) != expected_pw_ver:
            return False
        return True
    except Exception:
        return False


def verify_ui_password(provided: str, expected: str) -> bool:
    return hmac.compare_digest(provided.encode("utf-8"), expected.encode("utf-8"))


def verify_bearer_token(auth_header: str | None, expected_token: str) -> bool:
    if not auth_header or not expected_token:
        return False
    scheme, _, token = auth_header.partition(" ")
    if scheme.lower() != "bearer" or not token:
        return False
    return hmac.compare_digest(token.strip().encode("utf-8"), expected_token.encode("utf-8"))


def set_session_cookie(response: Response, settings: Settings, pw_ver: int = 0) -> None:
    token = create_session_token(settings.cadence_session_secret, pw_ver=pw_ver)
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        max_age=SESSION_TTL_SECONDS,
        httponly=True,
        samesite="lax",
        secure=settings.cadence_cookie_secure,
        path="/",
    )


def clear_session_cookie(response: Response) -> None:
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")


def is_ui_authenticated(request: Request, settings: Settings) -> bool:
    if settings.cadence_auth_bypass:
        return True
    token = request.cookies.get(SESSION_COOKIE_NAME)
    db = getattr(getattr(request, "app", None), "state", None)
    db_obj = getattr(db, "db", None) if db is not None else None
    pw_ver = get_password_version(db_obj) if db_obj is not None else None
    return verify_session_token(token, settings.cadence_session_secret, expected_pw_ver=pw_ver)


def require_ui_auth(request: Request, settings: Settings = Depends(get_settings)) -> None:
    if not is_ui_authenticated(request, settings):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required",
        )


class MCPBearerAuthMiddleware(BaseHTTPMiddleware):
    """Enforces Bearer token auth on /mcp ALWAYS (ignores CADENCE_AUTH_BYPASS)."""

    def __init__(self, app, expected_token: str) -> None:
        super().__init__(app)
        self.expected_token = expected_token

    async def dispatch(self, request: Request, call_next):
        if request.url.path == "/mcp" or request.url.path.startswith("/mcp/"):
            auth_header = request.headers.get("authorization")
            if not verify_bearer_token(auth_header, self.expected_token):
                return JSONResponse(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    content={"error": "Invalid or missing Bearer token for /mcp"},
                    headers={"WWW-Authenticate": "Bearer"},
                )
        return await call_next(request)
