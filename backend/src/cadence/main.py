"""FastAPI application entrypoint for Cadence BFF + static SPA + optional /mcp mount."""

from __future__ import annotations

import asyncio
from contextlib import AsyncExitStack, asynccontextmanager, suppress

from fastapi import FastAPI
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from cadence.auth import MCPBearerAuthMiddleware
from cadence.caldav_client import CalDAVClient
from cadence.config import get_settings
from cadence.db import OverlayDB
from cadence.external_calendars import ExternalCalendarService
from cadence.routers import auth, calendars, events, external_calendars, links, shares, tasks
from cadence.routers import settings as settings_router
from cadence.sync_service import SyncService
from cadence.vikunja_client import VikunjaClient


class CachedStaticFiles(StaticFiles):
    """StaticFiles serving hashed Vite assets with long-lived immutable caching."""

    async def get_response(self, path: str, scope):
        response = await super().get_response(path, scope)
        if response.status_code == 200:
            response.headers.setdefault("Cache-Control", "public, max-age=31536000, immutable")
        return response


def create_app() -> FastAPI:
    cfg = get_settings()
    db = OverlayDB(cfg.cadence_db_path)
    caldav = CalDAVClient(
        base_url=cfg.radicale_url,
        username=cfg.radicale_user,
        password=cfg.radicale_password,
        db=db,
        default_tz=cfg.cadence_timezone,
    )
    vikunja = VikunjaClient(
        base_url=cfg.vikunja_url,
        api_token=cfg.vikunja_api_token,
    )
    sync_service = SyncService(
        db=db,
        caldav=caldav,
        vikunja=vikunja,
        default_tz=cfg.cadence_timezone,
    )
    external_cal_service = ExternalCalendarService(db=db, caldav=caldav)

    mcp_app = None
    mcp_instance = None
    try:
        from cadence.mcp_server import build_mcp_server

        mcp_instance = build_mcp_server(
            sync_service,
            caldav,
            vikunja,
            db,
            external_calendars=external_cal_service,
        )
        if hasattr(mcp_instance, "http_app"):
            mcp_app = mcp_instance.http_app(path="/", stateless_http=True, json_response=True)
        else:
            mcp_app = mcp_instance.streamable_http_app()
    except ImportError:
        pass

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        async with AsyncExitStack() as stack:
            if mcp_app is not None and hasattr(mcp_app, "lifespan"):
                await stack.enter_async_context(mcp_app.lifespan(app))
            elif mcp_instance is not None and hasattr(mcp_instance, "session_manager"):
                await stack.enter_async_context(mcp_instance.session_manager.run())
            async def _external_sync_loop() -> None:
                while True:
                    await asyncio.sleep(60)
                    with suppress(Exception):
                        await external_cal_service.sync_due_subscriptions()

            bg_task = asyncio.create_task(_external_sync_loop())
            try:
                yield
            finally:
                bg_task.cancel()
                with suppress(asyncio.CancelledError):
                    await bg_task
                await vikunja.aclose()
                await caldav.aclose()

    app = FastAPI(title="Cadence", version="0.1.0", lifespan=lifespan)
    app.state.db = db
    app.state.caldav = caldav
    app.state.vikunja = vikunja
    app.state.sync = sync_service
    app.state.external_calendars = external_cal_service

    # Compress API JSON and text assets (~70% smaller mobile payloads)
    app.add_middleware(GZipMiddleware, minimum_size=500)

    # Always enforce Bearer token on /mcp (ignores CADENCE_AUTH_BYPASS)
    app.add_middleware(MCPBearerAuthMiddleware, expected_token=cfg.cadence_mcp_token)

    # Security headers added LAST so LIFO runs them outermost (including /mcp 401 responses)
    @app.middleware("http")
    async def add_security_headers(request, call_next):
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "same-origin")
        return response

    @app.get("/api/health", tags=["health"])
    async def health():
        radicale_ok, vikunja_ok = await asyncio.gather(caldav.ping(), vikunja.ping())
        sqlite_ok = False
        try:
            with db.connection() as conn:
                conn.execute("SELECT 1").fetchone()
            sqlite_ok = True
        except Exception:
            pass
        healthy = radicale_ok and vikunja_ok and sqlite_ok
        payload = {
            "status": "ok" if healthy else "degraded",
            "radicale": radicale_ok,
            "vikunja": vikunja_ok,
            "sqlite": sqlite_ok,
        }
        return JSONResponse(content=payload, status_code=200 if healthy else 503)

    app.include_router(auth.router)
    app.include_router(calendars.router)
    app.include_router(external_calendars.router)
    app.include_router(events.router)
    app.include_router(tasks.router)
    app.include_router(links.router)
    app.include_router(settings_router.router)
    app.include_router(settings_router.sync_router)
    app.include_router(shares.api_router)
    app.include_router(shares.public_router)

    if mcp_app is not None:
        app.mount("/mcp", mcp_app)

    static_dir = cfg.static_dir
    if static_dir is not None:
        assets_dir = static_dir / "assets"
        if assets_dir.exists():
            app.mount("/assets", CachedStaticFiles(directory=str(assets_dir)), name="assets")

        @app.get("/{full_path:path}", include_in_schema=False)
        async def spa_fallback(full_path: str):
            if (
                full_path.startswith("api/")
                or full_path.startswith("share/")
                or full_path == "mcp"
                or full_path.startswith("mcp/")
            ):
                return JSONResponse(status_code=404, content={"detail": "Not found"})
            candidate = (static_dir / full_path).resolve()
            if full_path and candidate.is_file() and static_dir.resolve() in candidate.parents:
                headers = {}
                if full_path in ("sw.js", "index.html", "manifest.webmanifest"):
                    headers["Cache-Control"] = "no-cache"
                return FileResponse(str(candidate), headers=headers)
            return FileResponse(
                str(static_dir / "index.html"),
                headers={"Cache-Control": "no-cache"},
            )

    return app


app = create_app()
