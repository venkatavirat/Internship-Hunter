from fastapi import APIRouter, Depends, Header
from fastapi.responses import Response
from fastapi.security import HTTPBasicCredentials
from sqlalchemy.orm import Session

from ..auth import auth_or_automation_secret, require_app_auth, security
from ..db import get_db
from ..models.schemas import AutomationRunRequest, AutomationRunResult, AutomationSettingsIn, AutomationSettingsOut, AutomationStatusOut
from ..services.automation_service import build_status, get_or_create_settings, log_event, run_discovery_and_automation

router = APIRouter()


def _require_access(credentials: HTTPBasicCredentials | None = Depends(security)) -> None:
    require_app_auth(credentials)


def _require_run_access(
    x_automation_secret: str | None = Header(default=None),
    credentials: HTTPBasicCredentials | None = Depends(security),
) -> bool:
    return auth_or_automation_secret(x_automation_secret, credentials)


@router.get('/automation/status', response_model=AutomationStatusOut, dependencies=[Depends(_require_access)])
def automation_status(db: Session = Depends(get_db)) -> dict:
    return build_status(db)


@router.put('/automation/settings', response_model=AutomationSettingsOut, dependencies=[Depends(_require_access)])
def update_automation_settings(payload: AutomationSettingsIn, db: Session = Depends(get_db)):
    settings = get_or_create_settings(db)
    for field, value in payload.model_dump().items():
        setattr(settings, field, value)
    db.add(settings)
    db.commit()
    db.refresh(settings)
    log_event(db, run_id=None, level='info', event='settings_updated', message='Automation settings updated.')
    return settings


@router.post('/automation/run', response_model=AutomationRunResult)
async def automation_run(
    payload: AutomationRunRequest,
    scheduled: bool = Depends(_require_run_access),
    db: Session = Depends(get_db),
):
    kind = 'scheduled' if scheduled else 'manual'
    run = await run_discovery_and_automation(db, query=payload.query, limit=payload.limit, kind=kind)
    return {'run': run, 'status': build_status(db)}


@router.post('/automation/stop', response_model=AutomationSettingsOut, dependencies=[Depends(_require_access)])
def automation_stop(db: Session = Depends(get_db)):
    settings = get_or_create_settings(db)
    settings.enabled = False
    settings.paused = True
    settings.emergency_stop = True
    db.add(settings)
    db.commit()
    db.refresh(settings)
    log_event(db, run_id=None, level='warning', event='emergency_stop', message='Emergency stop activated.')
    return settings


@router.post('/automation/pause', response_model=AutomationSettingsOut, dependencies=[Depends(_require_access)])
def automation_pause(db: Session = Depends(get_db)):
    settings = get_or_create_settings(db)
    settings.paused = True
    db.add(settings)
    db.commit()
    db.refresh(settings)
    log_event(db, run_id=None, level='info', event='paused', message='Automation paused.')
    return settings


@router.post('/automation/resume', response_model=AutomationSettingsOut, dependencies=[Depends(_require_access)])
def automation_resume(db: Session = Depends(get_db)):
    settings = get_or_create_settings(db)
    settings.paused = False
    settings.emergency_stop = False
    db.add(settings)
    db.commit()
    db.refresh(settings)
    log_event(db, run_id=None, level='info', event='resumed', message='Automation resumed.')
    return settings
