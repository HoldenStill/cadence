"""Authentication routes for single-user UI session."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status

from cadence.auth import (
    clear_session_cookie,
    is_ui_authenticated,
    set_session_cookie,
    verify_ui_password,
)
from cadence.config import Settings, get_settings
from cadence.models import LoginRequest

router = APIRouter(prefix="/api/auth", tags=["auth"])


@router.get("/session")
async def session_status(request: Request, settings: Settings = Depends(get_settings)):
    return {
        "authenticated": is_ui_authenticated(request, settings),
        "auth_bypass": settings.cadence_auth_bypass,
    }


@router.post("/login")
async def login(
    payload: LoginRequest,
    response: Response,
    settings: Settings = Depends(get_settings),
):
    if not verify_ui_password(payload.password, settings.cadence_ui_password):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect password",
        )
    set_session_cookie(response, settings)
    return {"authenticated": True}


@router.post("/logout")
async def logout(response: Response):
    clear_session_cookie(response)
    return {"authenticated": False}
