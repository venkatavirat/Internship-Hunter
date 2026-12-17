from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from ..auth import require_authenticated_user
from ..db import get_db
from ..models.db_models import Application, User
from ..models.schemas import ApplicationIn, ApplicationOut, ApplicationUpdate

router = APIRouter()


def _owned_query(db: Session, user_id: int):
    return db.query(Application).filter(Application.user_id == user_id)


@router.get("/applications", response_model=list[ApplicationOut])
def list_applications(current_user: User = Depends(require_authenticated_user), db: Session = Depends(get_db)) -> list[Application]:
    return _owned_query(db, current_user.id).order_by(Application.updated_at.desc(), Application.id.desc()).all()


@router.get("/applications/{app_id}", response_model=ApplicationOut)
def get_application(app_id: int, current_user: User = Depends(require_authenticated_user), db: Session = Depends(get_db)) -> Application:
    app = _owned_query(db, current_user.id).filter(Application.id == app_id).first()
    if not app:
        raise HTTPException(status_code=404, detail="Application not found")
    return app


@router.post("/applications", response_model=ApplicationOut)
def create_application(payload: ApplicationIn, current_user: User = Depends(require_authenticated_user), db: Session = Depends(get_db)) -> Application:
    url = (payload.url or "").strip()
    if url:
        existing = (
            _owned_query(db, current_user.id)
            .filter(Application.url == url)
            .order_by(Application.updated_at.desc(), Application.id.desc())
            .first()
        )
        if existing:
            for field, value in payload.model_dump().items():
                setattr(existing, field, value)
            db.add(existing)
            db.commit()
            db.refresh(existing)
            return existing

    app = Application(user_id=current_user.id, **payload.model_dump())
    db.add(app)
    db.commit()
    db.refresh(app)
    return app


@router.patch("/applications/{app_id}", response_model=ApplicationOut)
def update_application(app_id: int, payload: ApplicationUpdate, current_user: User = Depends(require_authenticated_user), db: Session = Depends(get_db)) -> Application:
    app = _owned_query(db, current_user.id).filter(Application.id == app_id).first()
    if not app:
        raise HTTPException(status_code=404, detail="Application not found")
    updates = payload.model_dump(exclude_unset=True)
    if "url" in updates:
        next_url = (updates["url"] or "").strip()
        updates["url"] = next_url
        if next_url:
            duplicate = (
                _owned_query(db, current_user.id)
                .filter(Application.url == next_url, Application.id != app_id)
                .first()
            )
            if duplicate:
                raise HTTPException(status_code=409, detail="Another application already uses this URL.")
    for field, value in updates.items():
        setattr(app, field, value)
    db.add(app)
    db.commit()
    db.refresh(app)
    return app


@router.delete("/applications/{app_id}")
def delete_application(app_id: int, current_user: User = Depends(require_authenticated_user), db: Session = Depends(get_db)) -> dict:
    app = _owned_query(db, current_user.id).filter(Application.id == app_id).first()
    if not app:
        raise HTTPException(status_code=404, detail="Application not found")
    db.delete(app)
    db.commit()
    return {"deleted": True, "id": app_id}
