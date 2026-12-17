import logging
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .auth import require_authenticated_user
from .config import get_settings
from .db import init_db
from .routers import admin, ai, analyze, applications, auth, automation, emails, health, jobs, profile, resume

logging.basicConfig(level=logging.INFO)
# httpx logs full request URLs at INFO; keep provider URLs/outbound traffic out of logs.
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpx2").setLevel(logging.WARNING)
logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    logger.info("Database initialized")
    yield


def _allowed_origins(settings) -> list[str]:
    configured = [origin.strip() for origin in settings.frontend_origins.split(",") if origin.strip()]
    legacy = settings.frontend_origin.strip()
    if legacy and legacy not in configured:
        configured.append(legacy)
    return configured


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(title=settings.app_name, lifespan=lifespan)

    origins = _allowed_origins(settings)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Content-Type", "Authorization", "X-Automation-Secret"],
    )

    protected = [Depends(require_authenticated_user)]
    # Health is public for uptime checks. Auth endpoints are public (they establish sessions).
    app.include_router(health.router, prefix="/api", tags=["health"])
    app.include_router(auth.router, prefix="/api", tags=["auth"])
    app.include_router(admin.router, prefix="/api", tags=["admin"])
    # Data/AI endpoints are protected and user-scoped.
    # Public job discovery endpoints (/jobs/search, /jobs/suggestions, /jobs/{id}) remain accessible;
    # personalized match and saved-search routes in jobs.py enforce require_authenticated_user.
    app.include_router(ai.router, prefix="/api", tags=["ai"], dependencies=protected)
    app.include_router(profile.router, prefix="/api", tags=["profile"], dependencies=protected)
    app.include_router(jobs.router, prefix="/api", tags=["jobs"])
    app.include_router(analyze.router, prefix="/api", tags=["analyze"], dependencies=protected)
    app.include_router(resume.router, prefix="/api", tags=["resume"], dependencies=protected)
    app.include_router(applications.router, prefix="/api", tags=["applications"], dependencies=protected)
    # Automation endpoints enforce their own access (session admin or scheduler secret).
    app.include_router(automation.router, prefix="/api", tags=["automation"])
    # Email endpoints enforce authentication individually; OAuth callback validates one-time state.
    app.include_router(emails.router, prefix="/api", tags=["emails"])

    return app


app = create_app()
