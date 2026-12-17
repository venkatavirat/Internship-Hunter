import hmac

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPBasic, HTTPBasicCredentials
from sqlalchemy.orm import Session

from .config import get_settings
from .db import get_db
from .models.db_models import User
from .services.auth_service import get_or_create_legacy_admin, get_session_user, normalize_email

security = HTTPBasic(auto_error=False)


def _unauthorized(detail: str = "Authentication required") -> HTTPException:
    # Do not send WWW-Authenticate: browsers would open a native auth dialog.
    return HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=detail)


def get_current_user_optional(
    request: Request,
    db: Session = Depends(get_db),
) -> User | None:
    settings = get_settings()
    token = request.cookies.get(getattr(settings, "session_cookie_name", "ih_session"))
    return get_session_user(db, token)


def get_current_user(user: User | None = Depends(get_current_user_optional)) -> User:
    if not user:
        raise _unauthorized()
    return user


def get_current_admin(user: User = Depends(get_current_user)) -> User:
    if user.role != "admin":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin access required")
    return user


def _legacy_basic_admin_user(credentials: HTTPBasicCredentials | None, db: Session) -> User | None:
    """Compatibility for existing Basic-auth deployments/scripts.

    Maps configured single-admin Basic credentials to the admin user record so
    user-owned routes can be scoped consistently.
    """
    settings = get_settings()
    if not settings.app_access_user or not settings.app_access_password or credentials is None:
        return None
    if not (
        hmac.compare_digest(credentials.username, settings.app_access_user)
        and hmac.compare_digest(credentials.password, settings.app_access_password)
    ):
        return None
    # Prefer configured local-dev admin email when it matches; otherwise use/create a legacy admin mapping.
    configured_admin_email = normalize_email(getattr(settings, "auth_dev_admin_email", ""))
    if configured_admin_email and normalize_email(credentials.username) == configured_admin_email:
        from .services.auth_service import get_user_by_email

        user = get_user_by_email(db, configured_admin_email)
        if user and user.role == "admin" and user.is_active:
            return user
    return get_or_create_legacy_admin(db)


def require_app_auth(
    request: Request,
    credentials: HTTPBasicCredentials | None = Depends(security),
    db: Session = Depends(get_db),
) -> User | None:
    """Primary API auth dependency.

    - Session cookie auth (Phase 1) is accepted.
    - Legacy Basic auth remains accepted for compatibility when configured.
    - If neither auth mechanism is configured, access remains open for local dev.
    """
    settings = get_settings()
    session_user = get_current_user_optional(request, db)
    if session_user:
        return session_user

    legacy_user = _legacy_basic_admin_user(credentials, db)
    if legacy_user:
        return legacy_user

    has_legacy = bool(settings.app_access_user and settings.app_access_password)
    has_session_mode = bool(getattr(settings, "auth_seed_local_dev", False))
    if not has_legacy and not has_session_mode:
        # Preserve old local-dev no-auth behavior when auth is not configured.
        return None
    # If auth is configured in any supported mode, require valid credentials.
    if has_legacy or has_session_mode:
        raise _unauthorized()
    return None


def require_authenticated_user(
    request: Request,
    credentials: HTTPBasicCredentials | None = Depends(security),
    db: Session = Depends(get_db),
) -> User:
    settings = get_settings()
    session_user = get_current_user_optional(request, db)
    if session_user:
        return session_user
    legacy_user = _legacy_basic_admin_user(credentials, db)
    if legacy_user:
        return legacy_user
    # If no auth configured at all, keep a stable local-dev user by creating/using the normal dev user? No.
    # Instead preserve explicit 401 to enforce Phase 1 behavior when session mode is enabled.
    if settings.app_access_user or settings.app_access_password or getattr(settings, "auth_seed_local_dev", False):
        raise _unauthorized()
    # No-auth local mode: map to/create a deterministic local user record so scoped endpoints work.
    from .services.auth_service import get_user_by_email, create_user

    email = normalize_email(getattr(settings, "auth_dev_user_email", "local@internshiphunter.local")) or "local@internshiphunter.local"
    user = get_user_by_email(db, email)
    if not user:
        user = create_user(db, email=email, password="local-dev-password", role="user")
        db.commit()
        db.refresh(user)
    return user


def auth_or_automation_secret(
    x_automation_secret: str | None,
    credentials: HTTPBasicCredentials | None,
    request: Request | None = None,
    db: Session | None = None,
) -> bool:
    """Allow scheduler secret OR authenticated admin/session/legacy auth."""
    settings = get_settings()
    automation_secret = getattr(settings, "automation_secret", "")
    if automation_secret and x_automation_secret and hmac.compare_digest(x_automation_secret, automation_secret):
        return True
    # No secret provided: require authenticated admin-capable access.
    if request is not None and db is not None:
        user = get_current_user_optional(request, db)
        if user:
            if user.role != "admin":
                raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin access required")
            return False
        legacy_user = _legacy_basic_admin_user(credentials, db)
        if legacy_user:
            if legacy_user.role != "admin":
                raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin access required")
            return False
        if automation_secret and not (settings.app_access_user and settings.app_access_password) and not getattr(settings, "auth_seed_local_dev", False):
            raise _unauthorized()
        if settings.app_access_user or settings.app_access_password or getattr(settings, "auth_seed_local_dev", False):
            raise _unauthorized()
        return False
    # Back-compat path (old call shape) - keep previous behavior.
    if automation_secret and not (settings.app_access_user and settings.app_access_password):
        raise _unauthorized()
    require_app_auth_simple(credentials)
    return False


def require_app_auth_simple(credentials: HTTPBasicCredentials | None = Depends(security)) -> None:
    settings = get_settings()
    if not settings.app_access_user or not settings.app_access_password:
        return
    if (
        credentials is None
        or not hmac.compare_digest(credentials.username, settings.app_access_user)
        or not hmac.compare_digest(credentials.password, settings.app_access_password)
    ):
        raise _unauthorized()
