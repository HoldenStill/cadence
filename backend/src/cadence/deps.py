"""FastAPI dependency helpers for accessing app-scoped services."""

from __future__ import annotations

from fastapi import Request

from cadence.caldav_client import CalDAVClient
from cadence.db import OverlayDB
from cadence.external_calendars import ExternalCalendarService
from cadence.sync_service import SyncService
from cadence.vikunja_client import VikunjaClient


def get_db(request: Request) -> OverlayDB:
    return request.app.state.db


def get_caldav(request: Request) -> CalDAVClient:
    return request.app.state.caldav


def get_vikunja(request: Request) -> VikunjaClient:
    return request.app.state.vikunja


def get_sync(request: Request) -> SyncService:
    return request.app.state.sync


def get_external_calendars(request: Request) -> ExternalCalendarService:
    return request.app.state.external_calendars
