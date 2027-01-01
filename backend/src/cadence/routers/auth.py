"""Authentication routes for single-user UI session."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status

from cadence.auth import (
    PASSWORD_HASH_SETTING_KEY,
    PASSWORD_VERSION_SETTING_KEY,
    clear_session_cookie,
    get_password_source,
    get_password_version,
    hash_password,
    is_ui_authenticated,
    require_ui_auth,
    set_session_cookie,
    verify_effective_ui_password,
)
from cadence.config import Settings, get_settings
from cadence.db import OverlayDB
from cadence.deps import get_db
from cadence.models import LoginRequest, PasswordChangeRequest, PasswordResetRequest

router = APIRouter(prefix="/api/auth", tags=["auth"])


@router.get("/session")
async def session_status(
    request: Request,
    settings: Settings = Depends(get_settings),
    db: OverlayDB = Depends(get_db),
):
    return {
        "authenticated": is_ui_authenticated(request, settings),
        "auth_bypass": settings.cadence_auth_bypass,
        "password_source": get_password_source(db),
    }


@router.post("/login")
async def login(
    payload: LoginRequest,
    response: Response,
    settings: Settings = Depends(get_settings),
    db: OverlayDB = Depends(get_db),
):
    if not verify_effective_ui_password(payload.password, settings, db):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect password",
        )
    set_session_cookie(response, settings, pw_ver=get_password_version(db))
    return {"authenticated": True, "password_source": get_password_source(db)}


@router.post("/change-password", dependencies=[Depends(require_ui_auth)])
async def change_password(
    payload: PasswordChangeRequest,
    response: Response,
    settings: Settings = Depends(get_settings),
    db: OverlayDB = Depends(get_db),
):
    if not verify_effective_ui_password(payload.current_password, settings, db):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Current password is incorrect",
        )
    next_ver = get_password_version(db) + 1
    db.set_settings(
        {
            PASSWORD_HASH_SETTING_KEY: hash_password(payload.new_password),
            PASSWORD_VERSION_SETTING_KEY: next_ver,
        }
    )
    set_session_cookie(response, settings, pw_ver=next_ver)
    return {"changed": True, "password_source": "custom"}


@router.delete("/password-override", dependencies=[Depends(require_ui_auth)])
async def reset_password_override(
    payload: PasswordResetRequest,
    response: Response,
    settings: Settings = Depends(get_settings),
    db: OverlayDB = Depends(get_db),
):
    if not verify_effective_ui_password(payload.current_password, settings, db):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Current password is incorrect",
        )
    db.delete_setting(PASSWORD_HASH_SETTING_KEY)
    next_ver = get_password_version(db) + 1
    db.set_settings({PASSWORD_VERSION_SETTING_KEY: next_ver})
    set_session_cookie(response, settings, pw_ver=next_ver)
    return {"reset": True, "password_source": "env"}


@router.post("/logout")
async def logout(response: Response):
    clear_session_cookie(response)
    return {"authenticated": False}
