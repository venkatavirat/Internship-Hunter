from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from ..db import get_db
from ..models.db_models import Application
from ..models.schemas import ApplicationIn, ApplicationOut, ApplicationUpdate

router = APIRouter()


@router.get("/applications", response_model=list[ApplicationOut])
def list_applications(db: Session = Depends(get_db)) -> list[Application]:
    return db.query(Application).order_by(Application.updated_at.desc(), Application.id.desc()).all()


@router.get("/applications/{app_id}", response_model=ApplicationOut)
def get_application(app_id: int, db: Session = Depends(get_db)) -> Application:
    app = db.get(Application, app_id)
    if not app:
        raise HTTPException(status_code=404, detail="Application not found")
    return app


@router.post("/applications", response_model=ApplicationOut)
def create_application(payload: ApplicationIn, db: Session = Depends(get_db)) -> Application:
    # Prevent obvious duplicates (same non-empty URL) to keep tracker reliable.
    url = (payload.url or "").strip()
    if url:
        existing = (
            db.query(Application)
            .filter(Application.url == url)
            .order_by(Application.updated_at.desc(), Application.id.desc())
            .first()
        )
        if existing:
            # Update lightweight fields if the new record carries more info.
            changed = False
            for field in ("job_id", "source", "title", "company", "location", "job_description"):
                value = getattr(payload, field)
                if value and not getattr(existing, field):
                    setattr(existing, field, value)
                    changed = True
            if payload.match_score is not None and existing.match_score is None:
                existing.match_score = payload.match_score
                changed = True
            if changed:
                db.add(existing)
                db.commit()
                db.refresh(existing)
            return existing

    app = Application(**payload.model_dump())
    db.add(app)
    db.commit()
    db.refresh(app)
    return app


@router.patch("/applications/{app_id}", response_model=ApplicationOut)
def update_application(app_id: int, payload: ApplicationUpdate, db: Session = Depends(get_db)) -> Application:
    app = db.get(Application, app_id)
    if not app:
        raise HTTPException(status_code=404, detail="Application not found")
    updates = payload.model_dump(exclude_unset=True, exclude_none=True)
    if "url" in updates:
        updates["url"] = updates["url"].strip()
        if updates["url"]:
            duplicate = (
                db.query(Application)
                .filter(Application.url == updates["url"], Application.id != app_id)
                .first()
            )
            if duplicate:
                raise HTTPException(status_code=409, detail="A tracked application with this URL already exists.")
    for field in ("title", "company", "location"):
        if field in updates:
            updates[field] = updates[field].strip()
    if "title" in updates and not updates["title"]:
        raise HTTPException(status_code=422, detail="Application title cannot be empty.")
    for field, value in updates.items():
        setattr(app, field, value)
    db.add(app)
    db.commit()
    db.refresh(app)
    return app


@router.delete("/applications/{app_id}")
def delete_application(app_id: int, db: Session = Depends(get_db)) -> dict:
    app = db.get(Application, app_id)
    if not app:
        raise HTTPException(status_code=404, detail="Application not found")
    db.delete(app)
    db.commit()
    return {"deleted": True, "id": app_id}
