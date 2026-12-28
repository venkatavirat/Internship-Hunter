import logging
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request, Response
from fastapi.responses import JSONResponse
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
        allow_headers=["Content-Type", "Authorization", "X-Automation-Secret", "X-CSRF-Token"],
    )

    # CSRF token endpoint - synchronizer-token design with server-side storage
    # Generates a cryptographically secure 64-char token and stores it in the user's session
    @app.get("/api/csrf-token", include_in_schema=False)
    def csrf_token_endpoint(request: Request) -> dict[str, str]:
        import secrets
        import string
        from .db import SessionLocal, get_db
        from .services.auth_service import get_session_user
        from .config import get_settings

        settings = get_settings()
        session_cookie_name = getattr(settings, "session_cookie_name", "ih_session")
        session_token = request.cookies.get(session_cookie_name)

        # Generate cryptographically secure token
        token = "".join(secrets.choice(string.ascii_letters + string.digits) for _ in range(64))

        # Store token in server-side session state if user is authenticated
        db = SessionLocal()
        try:
            session_user = get_session_user(db, session_token) if session_token else None
            if session_user:
                # Find the session record and store the CSRF token
                from .models.db_models import UserSession
                from .services.auth_service import hash_session_token
                if session_token:
                    session_id = hash_session_token(session_token)
                    session_record = db.get(UserSession, session_id)
                    if session_record:
                        session_record.csrf_token = token
                        db.add(session_record)
                        db.commit()
        finally:
            db.close()

        return {"csrf_token": token}

    # CSRF protection middleware - enforces X-CSRF-Token on cookie-authenticated
    # state-changing requests. Safe methods are excluded by browser same-origin policy.
    @app.middleware("http")
    async def csrf_protection_middleware(request: Request, call_next):
        # Skip CSRF check for safe methods (GET/HEAD/OPTIONS); browser SOP handles these
        if request.method in ("GET", "HEAD", "OPTIONS"):
            response = await call_next(request)
            return response

        # Determine if this is a cookie-authenticated request.
        # We check for the session cookie presence rather than a specific user ID,
        # since login/register/logout establish sessions and should remain CSRF-exempt.
        from .config import get_settings
        settings = get_settings()
        session_cookie_name = getattr(settings, "session_cookie_name", "ih_session")
        has_session_cookie = request.cookies.get(session_cookie_name) is not None

        # If no session cookie, this is a non-authenticated request; skip CSRF enforcement.
        # These routes either don't use cookies or are public endpoints.
        if not has_session_cookie:
            response = await call_next(request)
            return response

        # Auth endpoints that establish sessions are exempt from CSRF enforcement.
        # Login/register create new sessions; login CSRF is mitigated by requiring
        # the user to already know the target credentials.
        # Logout is NOT exempt - it requires CSRF protection.
        path = request.url.path
        if path.startswith("/api/auth/login") or path.startswith("/api/auth/register"):
            response = await call_next(request)
            return response

        # State-changing request with session cookie → CSRF token required
        csrf_token = request.headers.get("X-CSRF-Token")

        # Missing token → HTTP 403
        if not csrf_token:
            from fastapi.responses import JSONResponse
            return JSONResponse(
                content={"detail": "Missing X-CSRF-Token header"},
                status_code=403,
            )

        # Invalid token format (not 64 alphanumeric characters) → HTTP 403
        import re
        if not re.fullmatch(r"[A-Za-z0-9]{64}", csrf_token):
            from fastapi.responses import JSONResponse
            return JSONResponse(
                content={"detail": "Invalid X-CSRF-Token header"},
                status_code=403,
            )

        # Look up the stored CSRF token from server-side session state
        from .db import SessionLocal
        from .services.auth_service import get_session_user, hash_session_token
        from .models.db_models import UserSession
        from .config import get_settings

        settings = get_settings()
        session_cookie_name = getattr(settings, "session_cookie_name", "ih_session")
        session_token = request.cookies.get(session_cookie_name)

        if not session_token:
            # No session cookie value present → unauthenticated
            from fastapi.responses import JSONResponse
            return JSONResponse(
                content={"detail": "Missing session cookie"},
                status_code=401,
            )

        db = SessionLocal()
        try:
            session_id = hash_session_token(session_token)
            session_record = db.get(UserSession, session_id)
            if not session_record or session_record.revoked_at is not None:
                from fastapi.responses import JSONResponse
                return JSONResponse(
                    content={"detail": "Invalid session"},
                    status_code=401,
                )

            # Compare submitted token against server-stored token
            stored_csrf_token = session_record.csrf_token
            if not stored_csrf_token:
                from fastapi.responses import JSONResponse
                return JSONResponse(
                    content={"detail": "No CSRF token stored for session; call /api/csrf-token first"},
                    status_code=403,
                )

            if csrf_token != stored_csrf_token:
                from fastapi.responses import JSONResponse
                return JSONResponse(
                    content={"detail": "Invalid X-CSRF-Token: token does not match session"},
                    status_code=403,
                )
        finally:
            db.close()

        response = await call_next(request)
        return response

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
