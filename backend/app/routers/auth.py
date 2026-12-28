from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy.orm import Session
from sqlalchemy.exc import IntegrityError

from ..auth import get_current_user, get_current_user_optional
from ..config import get_settings
from ..db import get_db
from ..models.auth_schemas import AuthResponse, AuthStatusResponse, LoginRequest, RegisterRequest, UserOut
from ..models.db_models import User, utcnow
from ..services import rate_limit
from ..services.auth_service import (
    authenticate_user,
    clear_session_cookie,
    create_session,
    create_user,
    ensure_demo_user,
    get_user_by_email,
    is_demo_login_enabled,
    normalize_email,
    revoke_session,
    set_session_cookie,
)

router = APIRouter()

LOGIN_MAX_FAILURES = 8
LOGIN_WINDOW_SECONDS = 15 * 60
REGISTER_MAX_ATTEMPTS = 30
REGISTER_WINDOW_SECONDS = 60 * 60


def _client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def _enforce_rate_limit(key: str, *, limit: int, window_seconds: float, message: str) -> None:
    wait = rate_limit.retry_after(key, limit=limit, window_seconds=window_seconds)
    if wait is not None:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=message,
            headers={"Retry-After": str(wait)},
        )


def _user_out(user: User) -> UserOut:
    role = user.role if user.role in ("user", "admin") else "user"
    return UserOut(id=user.id, email=user.email, role=role, is_active=bool(user.is_active), created_at=user.created_at, last_login_at=user.last_login_at)


@router.get("/auth/status", response_model=AuthStatusResponse)
def auth_status(request: Request, db: Session = Depends(get_db)) -> AuthStatusResponse:
    settings = get_settings()
    user = get_current_user_optional(request, db)
    return AuthStatusResponse(
        authenticated=bool(user),
        user=_user_out(user) if user else None,
        demo_available=is_demo_login_enabled(settings),
    )


@router.post("/auth/demo", response_model=AuthResponse)
def demo_login(response: Response, request: Request, db: Session = Depends(get_db)) -> AuthResponse:
    settings = get_settings()
    if not is_demo_login_enabled(settings):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Demo login is only available in local development when AUTH_DEMO_ENABLED=true.",
        )
    user, _ = ensure_demo_user(db, settings)
    user.last_login_at = utcnow()
    db.add(user)
    token = create_session(
        db,
        user_id=user.id,
        settings=settings,
        user_agent=request.headers.get("user-agent"),
        ip=request.client.host if request.client else None,
    )
    db.commit()
    db.refresh(user)
    set_session_cookie(response, token, settings)
    return AuthResponse(user=_user_out(user))


@router.post("/auth/register", response_model=AuthResponse)
def register(payload: RegisterRequest, response: Response, request: Request, db: Session = Depends(get_db)) -> AuthResponse:
    settings = get_settings()
    email = normalize_email(str(payload.email))
    register_key = f"register:{_client_ip(request)}"
    _enforce_rate_limit(
        register_key,
        limit=REGISTER_MAX_ATTEMPTS,
        window_seconds=REGISTER_WINDOW_SECONDS,
        message="Too many registration attempts. Try again later.",
    )
    try:
        if get_user_by_email(db, email):
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Email is already registered")
        rate_limit.record_attempt(register_key, window_seconds=REGISTER_WINDOW_SECONDS)
        user = create_user(db, email=email, password=payload.password, role="user")
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Email is already registered")
    token = create_session(db, user_id=user.id, settings=settings, user_agent=request.headers.get("user-agent"), ip=request.client.host if request.client else None)
    db.commit()
    db.refresh(user)
    set_session_cookie(response, token, settings)
    return AuthResponse(user=_user_out(user))


@router.post("/auth/login", response_model=AuthResponse)
def login(payload: LoginRequest, response: Response, request: Request, db: Session = Depends(get_db)) -> AuthResponse:
    settings = get_settings()
    normalized_email = normalize_email(str(payload.email))
    login_key = f"login:{_client_ip(request)}:{normalized_email}"
    _enforce_rate_limit(
        login_key,
        limit=LOGIN_MAX_FAILURES,
        window_seconds=LOGIN_WINDOW_SECONDS,
        message="Too many failed login attempts. Try again later.",
    )
    user = authenticate_user(db, email=str(payload.email), password=payload.password)
    if not user:
        db.commit()
        rate_limit.record_attempt(login_key, window_seconds=LOGIN_WINDOW_SECONDS)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid email or password")
    rate_limit.clear(login_key)
    token = create_session(db, user_id=user.id, settings=settings, user_agent=request.headers.get("user-agent"), ip=request.client.host if request.client else None)
    db.commit()
    db.refresh(user)
    set_session_cookie(response, token, settings)
    return AuthResponse(user=_user_out(user))


@router.post("/auth/logout")
def logout(response: Response, request: Request, db: Session = Depends(get_db)) -> dict:
    settings = get_settings()
    token = request.cookies.get(getattr(settings, "session_cookie_name", "ih_session"))
    revoke_session(db, token)
    db.commit()
    clear_session_cookie(response, settings)
    return {"ok": True}


@router.get("/auth/me", response_model=AuthResponse)
def me(current_user: User = Depends(get_current_user)) -> AuthResponse:
    return AuthResponse(user=_user_out(current_user))
