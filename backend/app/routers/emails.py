from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from fastapi.responses import RedirectResponse
from fastapi.security import HTTPBasicCredentials
from sqlalchemy.orm import Session

from ..auth import auth_or_automation_secret, require_authenticated_user, security
from ..config import get_settings
from ..db import get_db
from ..models.db_models import EmailAccount, EmailMessage, User
from ..models.schemas import (
    EmailAccountOut,
    EmailConnectOut,
    EmailMessageActionIn,
    EmailMessageOut,
    EmailOverviewOut,
    EmailSyncResultOut,
    EmailSyncRunOut,
    EmailSyncSettingsIn,
)
from ..services import email_service
from ..services.email_service import EmailConfigError, EmailIntegrationError
from ..services.token_crypto import encryption_configured

router = APIRouter()


def _owned_account(db: Session, user_id: int, account_id: int) -> EmailAccount:
    account = (
        db.query(EmailAccount)
        .filter(EmailAccount.id == account_id, EmailAccount.user_id == user_id)
        .first()
    )
    if not account:
        raise HTTPException(status_code=404, detail="Connected email account not found.")
    return account


@router.get("/emails/overview", response_model=EmailOverviewOut)
def email_overview(
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
) -> dict:
    return email_service.build_email_overview(db, current_user.id)


@router.get("/emails/accounts", response_model=list[EmailAccountOut])
def email_accounts(
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(EmailAccount)
        .filter(EmailAccount.user_id == current_user.id)
        .order_by(EmailAccount.id.desc())
        .all()
    )
    return [email_service.serialize_account(row) for row in rows]


@router.post("/emails/connect/{provider}", response_model=EmailConnectOut)
def email_connect(
    provider: str,
    request: Request,
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
):
    try:
        return email_service.create_connect_url(db, current_user, provider, request)
    except EmailConfigError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Token encryption is not configured. Set EMAIL_TOKEN_ENCRYPTION_KEY.") from exc


@router.get("/emails/oauth/{provider}/callback", include_in_schema=True)
async def email_oauth_callback(
    provider: str,
    request: Request,
    state: str = Query(default=""),
    code: str = Query(default=""),
    error: str = Query(default=""),
    db: Session = Depends(get_db),
):
    """OAuth redirect target. Public by necessity; validates a one-time user-bound state."""
    try:
        await email_service.complete_oauth_callback(db, provider, state, code, error)
        target = email_service.frontend_redirect_url(connected=True)
    except EmailIntegrationError as exc:
        target = email_service.frontend_redirect_url(connected=False, message=str(exc))
    except Exception:
        target = email_service.frontend_redirect_url(connected=False, message="Could not connect the email account.")
    return RedirectResponse(url=target, status_code=302)


@router.post("/emails/accounts/{account_id}/sync", response_model=EmailSyncResultOut)
async def email_sync_account(
    account_id: int,
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
):
    account = _owned_account(db, current_user.id, account_id)
    run = await email_service.sync_account(db, account, kind="manual")
    db.refresh(account)
    return email_service.serialize_sync_result(run, account, db=db)


@router.delete("/emails/accounts/{account_id}", response_model=EmailAccountOut)
async def email_disconnect_account(
    account_id: int,
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
):
    account = _owned_account(db, current_user.id, account_id)
    account = await email_service.disconnect_account(db, account)
    return email_service.serialize_account(account)


@router.get("/emails/messages", response_model=list[EmailMessageOut])
def email_messages(
    status: str = Query(default="", max_length=30),
    classification: str = Query(default="", max_length=80),
    limit: int = Query(default=100, ge=1, le=200),
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
):
    query = db.query(EmailMessage).filter(EmailMessage.user_id == current_user.id)
    if status:
        query = query.filter(EmailMessage.status == status)
    if classification:
        query = query.filter(EmailMessage.classification == classification)
    rows = (
        query.order_by(EmailMessage.received_at.desc().nullslast(), EmailMessage.id.desc())
        .limit(limit)
        .all()
    )
    return [email_service.serialize_message(row) for row in rows]


@router.post("/emails/messages/{message_id}/action", response_model=EmailMessageOut)
def email_message_action(
    message_id: int,
    payload: EmailMessageActionIn,
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
):
    try:
        message = email_service.resolve_message_action(
            db,
            user_id=current_user.id,
            message_id=message_id,
            action=payload.action,
            application_id=payload.application_id,
            apply_status=payload.apply_status,
            override_classification=payload.override_classification,
            override_status=payload.override_status,
            note=payload.note,
        )
    except EmailIntegrationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if not message:
        raise HTTPException(status_code=404, detail="Email message not found.")
    return email_service.serialize_message(message)


@router.put("/emails/settings", response_model=dict)
def email_sync_settings(
    payload: EmailSyncSettingsIn,
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
):
    settings = email_service.update_sync_settings(
        db,
        current_user.id,
        enabled=payload.enabled,
        frequency=payload.frequency,
    )
    return {
        "email_sync_enabled": bool(settings.email_sync_enabled),
        "email_sync_frequency": settings.email_sync_frequency or "every_6h",
    }


@router.post("/emails/sync")
async def email_sync_all(
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
):
    """Manually sync every connected account for the signed-in user."""
    rows = (
        db.query(EmailAccount)
        .filter(EmailAccount.user_id == current_user.id, EmailAccount.status.in_(["connected", "error"]))
        .order_by(EmailAccount.id.asc())
        .all()
    )
    results = []
    for account in rows:
        if account.status != "connected":
            # A previously errored account can be retried manually after token refresh.
            account.status = "connected"
            db.add(account)
            db.commit()
        run = await email_service.sync_account(db, account, kind="manual")
        db.refresh(account)
        results.append(email_service.serialize_sync_result(run, account, db=db))
    return {"results": results, "overview": email_service.build_email_overview(db, current_user.id)}


def _scheduler_access(
    request: Request,
    x_automation_secret: str | None = Header(default=None),
    credentials: HTTPBasicCredentials | None = Depends(security),
    db: Session = Depends(get_db),
) -> tuple[bool, User | None]:
    return auth_or_automation_secret(x_automation_secret, credentials, request=request, db=db)


@router.post("/emails/sync-scheduled")
async def email_sync_scheduled(
    access: tuple[bool, User | None] = Depends(_scheduler_access),
    db: Session = Depends(get_db),
):
    """Scheduled email synchronization entrypoint for external cron (secret or user auth)."""
    scheduled, user = access
    runs = await email_service.sync_due_accounts(db, user_id=user.id if user else None)
    return {
        "kind": "scheduled" if scheduled else "manual",
        "runs": [email_service.serialize_sync_run(run) for run in runs],
        "count": len(runs),
    }


@router.get("/emails/status")
def email_integration_status(current_user: User = Depends(require_authenticated_user)):
    settings = get_settings()
    return {
        "providers": email_service.provider_info(settings),
        "token_encryption_configured": encryption_configured(),
        "max_messages_per_sync": int(getattr(settings, "email_sync_max_messages", 50) or 50),
        "scheduler_note": "Scheduled sync is triggered externally (GitHub Actions cron) via /api/emails/sync-scheduled with X-Automation-Secret. Vercel serverless functions do not run an in-process background scheduler.",
    }
