"""Main FastAPI Application Entrypoint."""

import asyncio
import hmac
from contextlib import asynccontextmanager
from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.orm import Session

from rezekify.api.deps import get_db
from rezekify.api.v1.accounts_router import accounts_router
from rezekify.api.v1.admin_router import admin_router
from rezekify.api.v1.auth_router import auth_router
from rezekify.api.v1.bridge_router import bridge_router
from rezekify.api.v1.categories_router import categories_router
from rezekify.api.v1.dashboard_router import analytics_router, dashboard_router
from rezekify.api.v1.gateway_router import gateway_router
from rezekify.api.v1.settings_router import settings_router
from rezekify.api.v1.transactions_router import transactions_router
from rezekify.api.v1.vaults_router import vaults_router
from rezekify.core.config import settings
from rezekify.gateway.telegram_bot import (
    dispatch_daily_bill_reminders,
    scheduled_bills_notifier,
)

__all__ = ["app", "dispatch_daily_bill_reminders", "scheduled_bills_notifier"]


@asynccontextmanager
async def lifespan(app: FastAPI):
    notifier_task = asyncio.create_task(scheduled_bills_notifier())
    try:
        yield
    finally:
        notifier_task.cancel()
        try:
            await notifier_task
        except asyncio.CancelledError:
            pass


app = FastAPI(
    title="rezekify Core API",
    version="1.0.0",
    description="Deterministic Double-Entry Personal Finance & Runway Engine",
    docs_url="/docs" if settings.SHOW_DOCS else None,
    redoc_url=None,
    openapi_url="/openapi.json" if settings.SHOW_DOCS else None,
    lifespan=lifespan,
)

app.add_middleware(
    TrustedHostMiddleware,
    allowed_hosts=settings.ALLOWED_HOSTS,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["*"],
)


@app.middleware("http")
async def enforce_gateway_secret(request: Request, call_next):
    """Defense-in-depth check ensuring decoupled traffic originates from the frontend gateway."""
    expected = settings.GATEWAY_SECRET.strip()
    if (
        expected
        and request.url.path != "/healthz"
        and not request.url.path.startswith("/api/v1/bridge/")
    ):  # bridge paths are protected by HMAC instead
        provided = request.headers.get("X-Gateway-Secret", "")
        if not hmac.compare_digest(provided, expected):
            return JSONResponse(status_code=403, content={"detail": "Forbidden"})
    return await call_next(request)

app.include_router(auth_router, prefix="/api/v1/auth", tags=["Auth"])
app.include_router(dashboard_router, prefix="/api/v1/dashboard", tags=["Dashboard"])
app.include_router(analytics_router, prefix="/api/v1/analytics", tags=["Analytics"])
app.include_router(transactions_router, prefix="/api/v1/transactions", tags=["Transactions"])
app.include_router(accounts_router, prefix="/api/v1/accounts", tags=["Accounts"])
app.include_router(categories_router, prefix="/api/v1/categories", tags=["Categories"])
app.include_router(vaults_router, prefix="/api/v1/vaults", tags=["Vaults"])
app.include_router(gateway_router, prefix="/api/v1/gateway", tags=["Gateway"])
app.include_router(settings_router, prefix="/api/v1/settings", tags=["Settings"])
app.include_router(admin_router, prefix="/api/v1/admin", tags=["Admin"])
app.include_router(bridge_router, prefix="/api/v1/bridge", tags=["Bridge"])


@app.get("/healthz", tags=["Health"])
def healthz(db: Session = Depends(get_db)):
    """Healthcheck probe for orchestrators, containers, and edge proxies."""
    try:
        db.execute(text("SELECT 1"))
        return {
            "status": "healthy",
            "database": "connected",
            "version": app.version,
        }
    except Exception:
        return JSONResponse(
            status_code=503,
            content={
                "status": "unhealthy",
                "database": "disconnected",
                "version": app.version,
            },
        )

