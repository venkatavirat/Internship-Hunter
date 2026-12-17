from fastapi import APIRouter, Depends, Header, Request
from fastapi.security import HTTPBasicCredentials
from sqlalchemy.orm import Session

from ..auth import auth_or_automation_secret, require_authenticated_user, security
from ..db import get_db
from ..models.db_models import User
from ..models.schemas import AutomationRunRequest, AutomationRunResult, AutomationSettingsIn, AutomationSettingsOut, AutomationStatusOut
from ..services.automation_service import build_status, get_or_create_settings, log_event, run_discovery_and_automation

router = APIRouter()


def _require_run_access(
    request: Request,
    x_automation_secret: str | None = Header(default=None),
    credentials: HTTPBasicCredentials | None = Depends(security),
    db: Session = Depends(get_db),
) -> tuple[bool, User | None]:
    return auth_or_automation_secret(x_automation_secret, credentials, request=request, db=db)


@router.get('/automation/status', response_model=AutomationStatusOut)
def automation_status(current_user: User = Depends(require_authenticated_user), db: Session = Depends(get_db)) -> dict:
    return build_status(db, user_id=current_user.id)


@router.put('/automation/settings', response_model=AutomationSettingsOut)
def update_automation_settings(
    payload: AutomationSettingsIn,
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
):
    settings = get_or_create_settings(db, user_id=current_user.id)
    for field, value in payload.model_dump().items():
        setattr(settings, field, value)
    db.add(settings)
    db.commit()
    db.refresh(settings)
    log_event(db, run_id=None, level='info', event='settings_updated', message='Automation settings updated.', user_id=current_user.id)
    return settings


@router.post('/automation/run', response_model=AutomationRunResult)
async def automation_run(
    payload: AutomationRunRequest,
    access: tuple[bool, User | None] = Depends(_require_run_access),
    db: Session = Depends(get_db),
):
    scheduled, user = access
    user_id = user.id if user is not None else None
    kind = 'scheduled' if scheduled else 'manual'
    run = await run_discovery_and_automation(db, query=payload.query, limit=payload.limit, kind=kind, user_id=user_id)
    return {'run': run, 'status': build_status(db, user_id=user_id)}


@router.post('/automation/stop', response_model=AutomationSettingsOut)
def automation_stop(current_user: User = Depends(require_authenticated_user), db: Session = Depends(get_db)):
    settings = get_or_create_settings(db, user_id=current_user.id)
    settings.enabled = False
    settings.paused = True
    settings.emergency_stop = True
    db.add(settings)
    db.commit()
    db.refresh(settings)
    log_event(db, run_id=None, level='warning', event='emergency_stop', message='Emergency stop activated.', user_id=current_user.id)
    return settings


@router.post('/automation/pause', response_model=AutomationSettingsOut)
def automation_pause(current_user: User = Depends(require_authenticated_user), db: Session = Depends(get_db)):
    settings = get_or_create_settings(db, user_id=current_user.id)
    settings.paused = True
    db.add(settings)
    db.commit()
    db.refresh(settings)
    log_event(db, run_id=None, level='info', event='paused', message='Automation paused.', user_id=current_user.id)
    return settings


@router.post('/automation/resume', response_model=AutomationSettingsOut)
def automation_resume(current_user: User = Depends(require_authenticated_user), db: Session = Depends(get_db)):
    settings = get_or_create_settings(db, user_id=current_user.id)
    settings.paused = False
    settings.emergency_stop = False
    db.add(settings)
    db.commit()
    db.refresh(settings)
    log_event(db, run_id=None, level='info', event='resumed', message='Automation resumed.', user_id=current_user.id)
    return settings
