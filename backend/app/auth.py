import hmac

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPBasic, HTTPBasicCredentials

from .config import get_settings

security = HTTPBasic(auto_error=False)


def require_app_auth(
    credentials: HTTPBasicCredentials | None = Depends(security),
) -> None:
    """Optional single-user Basic auth for public deployments.

    Leave APP_ACCESS_USER / APP_ACCESS_PASSWORD empty for local development.
    Public deployments must set both so resumes, profile data, and tracker data are not exposed.
    """
    settings = get_settings()
    if not settings.app_access_user or not settings.app_access_password:
        return
    if (
        credentials is None
        or not hmac.compare_digest(credentials.username, settings.app_access_user)
        or not hmac.compare_digest(credentials.password, settings.app_access_password)
    ):
        # Do not send WWW-Authenticate: browsers would open a native auth dialog
        # and swallow the fetch response instead of letting the SPA show its modal.
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required",
        )


def auth_or_automation_secret(x_automation_secret: str | None, credentials: HTTPBasicCredentials | None) -> bool:
    settings = get_settings()
    automation_secret = getattr(settings, "automation_secret", "")
    if automation_secret and x_automation_secret and hmac.compare_digest(x_automation_secret, automation_secret):
        return True
    if automation_secret and not (settings.app_access_user and settings.app_access_password):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required",
        )
    require_app_auth(credentials)
    return False
