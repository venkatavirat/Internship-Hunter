import re
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from ..auth import require_authenticated_user
from ..db import get_db
from ..models.db_models import Application, User
from ..models.schemas import ApplicationIn, ApplicationOut, ApplicationStatsOut, ApplicationUpdate
from ..services.job_sources.common import normalize_url

router = APIRouter()

_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_INACTIVE_STATUSES = {"rejected", "withdrawn", "failed"}
_INTERESTED_STATUSES = {"interested", "saved", "queued", "manual_review"}
_SUBMITTED_STATUSES = {"applied", "assessment", "interview", "offer", "rejected", "withdrawn"}
_RESPONDED_STATUSES = {"assessment", "interview", "offer", "rejected"}


def _owned_query(db: Session, user_id: int):
    return db.query(Application).filter(Application.user_id == user_id)


def _clean_date(value: str | None) -> str:
    raw = (value or "").strip()
    if not raw:
        return ""
    if not _DATE_RE.match(raw):
        raise HTTPException(status_code=422, detail="Dates must use YYYY-MM-DD format.")
    try:
        datetime.strptime(raw, "%Y-%m-%d")
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="Invalid calendar date.") from exc
    return raw


def _today_iso() -> str:
    return datetime.now(timezone.utc).date().isoformat()


def _normalized_url(value: str | None) -> str:
    raw = (value or "").strip()
    if not raw:
        return ""
    return normalize_url(raw) or raw


def _to_out(app: Application, *, duplicate_existing: bool = False) -> ApplicationOut:
    out = ApplicationOut.model_validate(app)
    if duplicate_existing:
        return out.model_copy(update={"duplicate_existing": True})
    return out


def compute_application_stats(rows: list[Application]) -> ApplicationStatsOut:
    total = len(rows)
    active = sum(1 for r in rows if r.status not in _INACTIVE_STATUSES)
    interested = sum(1 for r in rows if r.status in _INTERESTED_STATUSES)
    applied = sum(1 for r in rows if r.status == "applied")
    assessment = sum(1 for r in rows if r.status == "assessment")
    interviews = sum(1 for r in rows if r.status == "interview")
    offers = sum(1 for r in rows if r.status == "offer")
    rejected = sum(1 for r in rows if r.status == "rejected")
    withdrawn = sum(1 for r in rows if r.status == "withdrawn")
    submitted_total = sum(1 for r in rows if r.status in _SUBMITTED_STATUSES)
    responded_total = sum(1 for r in rows if r.status in _RESPONDED_STATUSES)
    response_rate = round((responded_total / submitted_total) * 100.0, 1) if submitted_total > 0 else 0.0
    return ApplicationStatsOut(
        total=total,
        active=active,
        interested=interested,
        applied=applied,
        assessment=assessment,
        interviews=interviews,
        offers=offers,
        rejected=rejected,
        withdrawn=withdrawn,
        submitted_total=submitted_total,
        responded_total=responded_total,
        response_rate=response_rate,
    )


@router.get("/applications/stats", response_model=ApplicationStatsOut)
def application_stats(
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
) -> ApplicationStatsOut:
    rows = _owned_query(db, current_user.id).all()
    return compute_application_stats(rows)


@router.get("/applications", response_model=list[ApplicationOut])
def list_applications(
    q: str = Query(default="", max_length=200),
    status: str = Query(default="", max_length=50),
    sort: str = Query(default="updated_desc", pattern="^(updated_desc|created_desc|deadline_asc|follow_up_asc|match_desc|company_asc|title_asc)$"),
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
) -> list[ApplicationOut]:
    query = _owned_query(db, current_user.id)
    if status:
        if status == "interested":
            query = query.filter(Application.status.in_(["interested", "saved"]))
        else:
            query = query.filter(Application.status == status)
    needle = q.strip().lower()
    if needle:
        like = f"%{needle}%"
        query = query.filter(
            or_(
                func.lower(Application.title).like(like),
                func.lower(Application.company).like(like),
                func.lower(Application.location).like(like),
                func.lower(Application.notes).like(like),
            )
        )

    rows = query.order_by(Application.updated_at.desc(), Application.id.desc()).all()
    if sort == "created_desc":
        rows.sort(key=lambda r: (r.created_at.timestamp() if r.created_at else 0.0, r.id), reverse=True)
    elif sort == "match_desc":
        rows.sort(key=lambda r: (r.match_score if r.match_score is not None else -1, r.id), reverse=True)
    elif sort == "company_asc":
        rows.sort(key=lambda r: ((r.company or "").lower(), (r.title or "").lower(), r.id))
    elif sort == "title_asc":
        rows.sort(key=lambda r: ((r.title or "").lower(), (r.company or "").lower(), r.id))
    elif sort == "deadline_asc":
        rows.sort(key=lambda r: (0 if r.deadline_date else 1, r.deadline_date or "9999-99-99", -r.id))
    elif sort == "follow_up_asc":
        rows.sort(key=lambda r: (0 if r.follow_up_date else 1, r.follow_up_date or "9999-99-99", -r.id))

    return [_to_out(r) for r in rows]


@router.get("/applications/{app_id}", response_model=ApplicationOut)
def get_application(
    app_id: int,
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
) -> ApplicationOut:
    app = _owned_query(db, current_user.id).filter(Application.id == app_id).first()
    if not app:
        raise HTTPException(status_code=404, detail="Application not found")
    return _to_out(app)


@router.post("/applications", response_model=ApplicationOut)
def create_application(
    payload: ApplicationIn,
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
) -> ApplicationOut:
    norm_url = _normalized_url(payload.url)
    applied_date = _clean_date(payload.applied_date)
    deadline_date = _clean_date(payload.deadline_date)
    follow_up_date = _clean_date(payload.follow_up_date)
    if payload.status == "applied" and not applied_date:
        applied_date = _today_iso()

    existing: Application | None = None
    if norm_url:
        candidates = (
            _owned_query(db, current_user.id)
            .filter(Application.url != "")
            .order_by(Application.updated_at.desc(), Application.id.desc())
            .all()
        )
        for cand in candidates:
            if _normalized_url(cand.url) == norm_url:
                existing = cand
                break
    elif payload.company.strip():
        norm_title = re.sub(r"\s+", " ", payload.title.strip().lower())
        norm_company = re.sub(r"\s+", " ", payload.company.strip().lower())
        candidates = (
            _owned_query(db, current_user.id)
            .filter(Application.url == "")
            .order_by(Application.updated_at.desc(), Application.id.desc())
            .all()
        )
        for cand in candidates:
            if (
                re.sub(r"\s+", " ", (cand.title or "").strip().lower()) == norm_title
                and re.sub(r"\s+", " ", (cand.company or "").strip().lower()) == norm_company
            ):
                existing = cand
                break

    if existing:
        # Preserve existing user-entered status, notes, and dates; only backfill missing metadata.
        changed = False
        if not (existing.company or "").strip() and payload.company.strip():
            existing.company = payload.company.strip()
            changed = True
        if not (existing.location or "").strip() and payload.location.strip():
            existing.location = payload.location.strip()
            changed = True
        if not (existing.source or "").strip() and payload.source.strip():
            existing.source = payload.source.strip()
            changed = True
        if not (existing.job_id or "").strip() and payload.job_id.strip():
            existing.job_id = payload.job_id.strip()
            changed = True
        if not (existing.job_description or "").strip() and payload.job_description.strip():
            existing.job_description = payload.job_description
            changed = True
        if existing.match_score is None and payload.match_score is not None:
            existing.match_score = payload.match_score
            changed = True
        if not (existing.notes or "").strip() and payload.notes.strip():
            existing.notes = payload.notes
            changed = True
        if not (existing.deadline_date or "").strip() and deadline_date:
            existing.deadline_date = deadline_date
            changed = True
        if not (existing.follow_up_date or "").strip() and follow_up_date:
            existing.follow_up_date = follow_up_date
            changed = True
        if changed:
            db.add(existing)
            db.commit()
            db.refresh(existing)
        return _to_out(existing, duplicate_existing=True)

    data = payload.model_dump()
    raw_origin = (payload.origin or "").strip().lower()
    if raw_origin in {"manual", "discovery", "automation"}:
        data["origin"] = raw_origin
    elif payload.job_id.strip() or payload.source.strip().lower() in {"remotive", "arbeitnow", "jobicy", "analysis"}:
        data["origin"] = "discovery"
    else:
        data["origin"] = "manual"
    data["title"] = payload.title.strip()
    data["company"] = payload.company.strip()
    data["location"] = payload.location.strip()
    data["url"] = norm_url
    data["applied_date"] = applied_date
    data["deadline_date"] = deadline_date
    data["follow_up_date"] = follow_up_date

    app = Application(user_id=current_user.id, **data)
    db.add(app)
    db.commit()
    db.refresh(app)
    return _to_out(app)


@router.patch("/applications/{app_id}", response_model=ApplicationOut)
def update_application(
    app_id: int,
    payload: ApplicationUpdate,
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
) -> ApplicationOut:
    app = _owned_query(db, current_user.id).filter(Application.id == app_id).first()
    if not app:
        raise HTTPException(status_code=404, detail="Application not found")
    updates = payload.model_dump(exclude_unset=True)
    if "url" in updates:
        next_url = _normalized_url(updates["url"])
        updates["url"] = next_url
        if next_url:
            others = (
                _owned_query(db, current_user.id)
                .filter(Application.url != "", Application.id != app_id)
                .all()
            )
            if any(_normalized_url(other.url) == next_url for other in others):
                raise HTTPException(status_code=409, detail="Another application already uses this URL.")

    for date_field in ("applied_date", "deadline_date", "follow_up_date"):
        if date_field in updates:
            updates[date_field] = _clean_date(updates[date_field])

    if updates.get("status") == "applied" and "applied_date" not in updates and not (app.applied_date or "").strip():
        updates["applied_date"] = _today_iso()

    for field, value in updates.items():
        if field in {"title", "company", "location"} and isinstance(value, str):
            value = value.strip()
        setattr(app, field, value)
    db.add(app)
    db.commit()
    db.refresh(app)
    return _to_out(app)


@router.delete("/applications/{app_id}")
def delete_application(
    app_id: int,
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
) -> dict:
    app = _owned_query(db, current_user.id).filter(Application.id == app_id).first()
    if not app:
        raise HTTPException(status_code=404, detail="Application not found")
    db.delete(app)
    db.commit()
    return {"deleted": True, "id": app_id}
