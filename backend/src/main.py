from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from typing import AsyncIterator

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text
from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from core.config import Settings, get_settings
from core.database import database
from core.exceptions import AppException
from core.scheduler import JOB_BACKUP, JOB_RISK_BATCH, get_scheduler
from core.version import APP_VERSION

from api.router import api_router
from features.analytics.batch import run_scheduled_risk_batch
from features.system.service import run_scheduled_backup

logger = logging.getLogger(__name__)

if get_settings().debug:
    _email_logger = logging.getLogger("shared.email")
    _email_logger.setLevel(logging.INFO)
    if not _email_logger.handlers:
        _email_handler = logging.StreamHandler()
        _email_handler.setFormatter(
            logging.Formatter("%(levelname)s:%(name)s:%(message)s")
        )
        _email_logger.addHandler(_email_handler)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    cfg = get_settings()
    async with database.engine.connect() as conn:
        await conn.execute(text("SELECT 1"))

    scheduler = get_scheduler()
    if cfg.scheduler_enabled:
        # Risk first: it is the cheaper of the two and its 02:00 slot clears
        # the 03:00 backup, so on a slow night the backup is what gets squeezed
        # rather than the scores.
        scheduler.register(
            JOB_RISK_BATCH, cfg.risk_batch_cron, run_scheduled_risk_batch
        )
        scheduler.register(JOB_BACKUP, cfg.backup_cron, run_scheduled_backup)
        scheduler.start()
    else:
        logger.info(
            "Background scheduler disabled (SCHEDULER_ENABLED=false); "
            "no cron jobs registered"
        )

    try:
        yield
    finally:
        # Before the engine is disposed: shutdown cancels whatever is still
        # running and waits for it to release its connection.
        await scheduler.shutdown()
        await database.dispose()


class UnhandledExceptionMiddleware:
    """Return a CORS-compatible JSON 500 for unhandled errors.

    Starlette's ServerErrorMiddleware sits outside CORSMiddleware, so its
    plain-text 500 carries no Access-Control-Allow-Origin header. The browser
    then hides the response and reports a transport failure. Catching inside
    CORS keeps the real status and a stable JSON envelope visible to clients.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        response_started = False

        async def send_wrapper(message: Message) -> None:
            nonlocal response_started
            if message["type"] == "http.response.start":
                response_started = True
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        except Exception:
            if response_started:
                raise
            logger.exception(
                "Unhandled error on %s %s",
                scope.get("method"),
                scope.get("path"),
            )
            response = JSONResponse(
                status_code=500,
                content={
                    "detail": {
                        "code": "internal_error",
                        "message": "Something went wrong. Please try again.",
                    }
                },
            )
            await response(scope, receive, send)


class SecurityHeadersMiddleware:
    """Attach baseline security headers to every response.

    The API serves JSON only, so the browser-facing protections are narrow:
    no MIME sniffing, no referrer leakage, and no caching of authenticated
    payloads. HSTS is enabled for non-debug deployments; browsers ignore it
    when the request arrived over plain HTTP.
    """

    def __init__(self, app: ASGIApp, *, hsts: bool = False) -> None:
        self.app = app
        self.hsts = hsts

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path = scope.get("path", "")
        is_api = path == "/api" or path.startswith("/api/")

        async def send_wrapper(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers.setdefault("x-content-type-options", "nosniff")
                headers.setdefault("referrer-policy", "no-referrer")
                if is_api:
                    headers.setdefault("cache-control", "no-store")
                if self.hsts:
                    headers.setdefault(
                        "strict-transport-security",
                        "max-age=31536000; includeSubDomains",
                    )
            await send(message)

        await self.app(scope, receive, send_wrapper)


settings: Settings = get_settings()


def _docs_urls(debug: bool) -> dict[str, str | None]:
    """Interactive API docs are a development tool, not a public surface."""
    return {
        "docs_url": "/docs" if debug else None,
        "redoc_url": "/redoc" if debug else None,
        "openapi_url": "/openapi.json" if debug else None,
    }


app = FastAPI(
    title="QR Based Attendance System",
    version=APP_VERSION,
    **_docs_urls(settings.debug),
)

# Added first so CORSMiddleware wraps it: the 500 response must pass through
# CORS to carry Access-Control-Allow-Origin.
app.add_middleware(UnhandledExceptionMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins.split(","),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
# Added last so it is the outermost layer and also stamps error responses.
app.add_middleware(SecurityHeadersMiddleware, hsts=not settings.debug)


@app.exception_handler(AppException)
async def app_exception_handler(request: Request, exc: AppException) -> JSONResponse:
    return JSONResponse(status_code=exc.status_code, content={"detail": exc.to_dict()})


app.include_router(api_router)


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok", "version": APP_VERSION}
