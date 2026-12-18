import csv
import io
import re
from datetime import date, datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from ..auth import require_authenticated_user
from ..db import get_db
from ..models.db_models import (
    Application,
    ApplicationEvent,
    AutomationQueueItem,
    EmailMessage,
    User,
)
from ..models.schemas import (
    ApplicationDetailOut,
    ApplicationEventOut,
    ApplicationIn,
    ApplicationOut,
    ApplicationStatsOut,
    ApplicationUpdate,
    CSVImportResponse,
    CSVImportRowResult,
)
from ..services.application_service import (
    INACTIVE_STATUSES,
    INTERESTED_STATUSES,
    PENDING_RESPONSE_STATUSES,
    RESPONDED_STATUSES,
    SUBMITTED_STATUSES,
    add_application_event,
    serialize_event,
)
from ..services.job_sources.common import normalize_url

router = APIRouter()

_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
MAX_CSV_BYTES = 1_000_000
MAX_CSV_ROWS = 1000

STATUS_ALIASES: dict[str, str] = {
    "interested": "interested",
    "preparing": "preparing",
    "saved": "saved",
    "queued": "queued",
    "manual review": "manual_review",
    "manual_review": "manual_review",
    "applied": "applied",
    "application received": "application_received",
    "application_received": "application_received",
    "received": "application_received",
    "assessment": "assessment",
    "interview": "interview",
    "shortlisted": "shortlisted",
    "shortlist": "shortlisted",
    "offer": "offer",
    "offered": "offer",
    "rejected": "rejected",
    "withdrawn": "withdrawn",
    "no response": "no_response",
    "no_response": "no_response",
    "failed": "failed",
}

CSV_HEADER_ALIASES: dict[str, str] = {
    "title": "title",
    "role": "title",
    "position": "title",
    "job_title": "title",
    "company": "company",
    "company_name": "company",
    "employer": "company",
    "location": "location",
    "url": "url",
    "job_url": "url",
    "link": "url",
    "posting_url": "url",
    "status": "status",
    "stage": "status",
    "source": "source",
    "platform": "source",
    "origin": "origin",
    "applied_date": "applied_date",
    "application_date": "applied_date",
    "date_applied": "applied_date",
    "deadline_date": "deadline_date",
    "deadline": "deadline_date",
    "follow_up_date": "follow_up_date",
    "followup_date": "follow_up_date",
    "follow_up": "follow_up_date",
    "notes": "notes",
    "description": "job_description",
    "job_description": "job_description",
    "employment_type": "employment_type",
    "type": "employment_type",
    "salary_text": "salary_text",
    "salary": "salary_text",
    "stipend": "salary_text",
    "resume_used": "resume_used",
    "resume": "resume_used",
    "cover_letter": "cover_letter",
    "recruiter_name": "recruiter_name",
    "contact_name": "recruiter_name",
    "recruiter_email": "recruiter_email",
    "contact_email": "recruiter_email",
    "next_action": "next_action",
    "interview_date": "interview_date",
    "assessment_deadline": "assessment_deadline",
    "match_score": "match_score",
    "job_id": "job_id",
}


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


def _clean_norm(value: str | None) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9 ]", " ", (value or "").lower())).strip()


def _to_out(app: Application, *, duplicate_existing: bool = False) -> ApplicationOut:
    out = ApplicationOut.model_validate(app)
    if duplicate_existing:
        return out.model_copy(update={"duplicate_existing": True})
    return out


def _parse_date_only(value: str | None) -> date | None:
    if not value:
        return None
    try:
        return datetime.strptime(str(value)[:10], "%Y-%m-%d").date()
    except ValueError:
        return None


def _record_date(app: Application) -> date | None:
    applied = _parse_date_only(app.applied_date)
    if applied:
        return applied
    if app.created_at:
        created = app.created_at
        if created.tzinfo is None:
            created = created.replace(tzinfo=timezone.utc)
        return created.astimezone(timezone.utc).date()
    return None


def compute_application_stats(rows: list[Application], events: list[ApplicationEvent] | None = None) -> ApplicationStatsOut:
    now = datetime.now(timezone.utc)
    today = now.date()
    week_start = today - timedelta(days=today.weekday())
    month_start = today.replace(day=1)

    total = len(rows)
    active = sum(1 for r in rows if r.status not in INACTIVE_STATUSES)
    interested = sum(1 for r in rows if r.status in INTERESTED_STATUSES)
    preparing = sum(1 for r in rows if r.status == "preparing")
    applied = sum(1 for r in rows if r.status == "applied")
    application_received = sum(1 for r in rows if r.status == "application_received")
    assessment = sum(1 for r in rows if r.status == "assessment")
    interviews = sum(1 for r in rows if r.status == "interview")
    shortlisted = sum(1 for r in rows if r.status == "shortlisted")
    offers = sum(1 for r in rows if r.status == "offer")
    rejected = sum(1 for r in rows if r.status == "rejected")
    withdrawn = sum(1 for r in rows if r.status == "withdrawn")
    no_response = sum(1 for r in rows if r.status == "no_response")

    reached: set[str] = set()
    for row in rows:
        reached.add(row.status)
    for event in events or []:
        if event.new_status:
            reached.add(event.new_status)

    events_by_app: dict[int, set[str]] = {}
    for event in events or []:
        if event.new_status:
            events_by_app.setdefault(event.application_id, set()).add(event.new_status)
    submitted_total = sum(
        1
        for r in rows
        if r.status in SUBMITTED_STATUSES or bool(events_by_app.get(r.id, set()) & SUBMITTED_STATUSES)
    )
    responded_total = sum(
        1
        for r in rows
        if r.status in RESPONDED_STATUSES or bool(events_by_app.get(r.id, set()) & RESPONDED_STATUSES)
    )
    response_rate = round((responded_total / submitted_total) * 100.0, 1) if submitted_total > 0 else 0.0
    # Per-row reached logic for conversion accuracy.
    interview_reached_count = sum(
        1
        for r in rows
        if r.status in {"interview", "shortlisted", "offer"} or bool(events_by_app.get(r.id, set()) & {"interview", "shortlisted", "offer"})
    )
    offer_reached_count = sum(
        1
        for r in rows
        if r.status == "offer" or "offer" in events_by_app.get(r.id, set())
    )
    interview_conversion = round((interview_reached_count / submitted_total) * 100.0, 1) if submitted_total > 0 else 0.0
    offer_conversion = round((offer_reached_count / submitted_total) * 100.0, 1) if submitted_total > 0 else 0.0

    week_count = 0
    month_count = 0
    for row in rows:
        # "Applied" statistics must not count saved/interested rows just because they were created today.
        rec_date = _parse_date_only(row.applied_date)
        if rec_date is None and row.status in SUBMITTED_STATUSES:
            rec_date = _record_date(row)
        if rec_date and rec_date >= week_start:
            week_count += 1
        if rec_date and rec_date >= month_start:
            month_count += 1

    pending_responses = sum(
        1 for r in rows if r.status in PENDING_RESPONSE_STATUSES and r.status not in INACTIVE_STATUSES
    )
    upcoming = 0
    overdue = 0
    for row in rows:
        if not row.follow_up_date or row.follow_up_done or row.status in INACTIVE_STATUSES:
            continue
        due = _parse_date_only(row.follow_up_date)
        if not due:
            continue
        if due < today:
            overdue += 1
        else:
            upcoming += 1

    return ApplicationStatsOut(
        total=total,
        active=active,
        interested=interested,
        preparing=preparing,
        applied=applied,
        application_received=application_received,
        assessment=assessment,
        interviews=interviews,
        shortlisted=shortlisted,
        offers=offers,
        rejected=rejected,
        withdrawn=withdrawn,
        no_response=no_response,
        submitted_total=submitted_total,
        responded_total=responded_total,
        response_rate=response_rate,
        applied_this_week=week_count,
        applied_this_month=month_count,
        pending_responses=pending_responses,
        interview_conversion_rate=interview_conversion,
        offer_conversion_rate=offer_conversion,
        upcoming_follow_ups=upcoming,
        overdue_follow_ups=overdue,
    )


@router.get("/applications/stats", response_model=ApplicationStatsOut)
def application_stats(
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
) -> ApplicationStatsOut:
    rows = _owned_query(db, current_user.id).all()
    events = db.query(ApplicationEvent).filter(ApplicationEvent.user_id == current_user.id).all()
    return compute_application_stats(rows, events)


@router.get("/applications", response_model=list[ApplicationOut])
def list_applications(
    q: str = Query(default="", max_length=200),
    status: str = Query(default="", max_length=50),
    company: str = Query(default="", max_length=300),
    source: str = Query(default="", max_length=100),
    date_from: str = Query(default="", max_length=32),
    date_to: str = Query(default="", max_length=32),
    sort: str = Query(default="updated_desc", pattern="^(updated_desc|created_desc|deadline_asc|follow_up_asc|match_desc|company_asc|title_asc)$"),
    offset: int = Query(default=0, ge=0),
    limit: int | None = Query(default=None, ge=1, le=500),
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
) -> list[ApplicationOut]:
    query = _owned_query(db, current_user.id)
    if status:
        if status == "interested":
            query = query.filter(Application.status.in_(list(INTERESTED_STATUSES)))
        else:
            query = query.filter(Application.status == status)
    if company.strip():
        query = query.filter(func.lower(Application.company) == company.strip().lower())
    if source.strip():
        query = query.filter(func.lower(Application.source) == source.strip().lower())
    needle = q.strip().lower()
    if needle:
        like = f"%{needle}%"
        query = query.filter(
            or_(
                func.lower(Application.title).like(like),
                func.lower(Application.company).like(like),
                func.lower(Application.location).like(like),
                func.lower(Application.notes).like(like),
                func.lower(Application.source).like(like),
                func.lower(Application.next_action).like(like),
                func.lower(Application.recruiter_name).like(like),
            )
        )

    rows = query.order_by(Application.updated_at.desc(), Application.id.desc()).all()
    if date_from or date_to:
        start = _parse_date_only(date_from)
        end = _parse_date_only(date_to)
        filtered = []
        for row in rows:
            rec = _record_date(row)
            if rec is None:
                continue
            if start and rec < start:
                continue
            if end and rec > end:
                continue
            filtered.append(row)
        rows = filtered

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

    if offset:
        rows = rows[offset:]
    if limit is not None:
        rows = rows[:limit]
    return [_to_out(r) for r in rows]


@router.get("/applications/{app_id}", response_model=ApplicationDetailOut)
def get_application(
    app_id: int,
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
) -> ApplicationDetailOut:
    app = _owned_query(db, current_user.id).filter(Application.id == app_id).first()
    if not app:
        raise HTTPException(status_code=404, detail="Application not found")
    events = (
        db.query(ApplicationEvent)
        .filter(ApplicationEvent.application_id == app.id, ApplicationEvent.user_id == current_user.id)
        .order_by(ApplicationEvent.occurred_at.asc(), ApplicationEvent.id.asc())
        .all()
    )
    if not events:
        # Legacy rows created before history tracking still show a timeline origin.
        history = [
            {
                "id": 0,
                "application_id": app.id,
                "event_type": "created",
                "previous_status": "",
                "new_status": app.status,
                "source": app.origin or "manual",
                "email_message_id": None,
                "note": "Application record created.",
                "occurred_at": app.created_at,
                "created_at": app.created_at,
            }
        ]
    else:
        history = [serialize_event(event) for event in events]
    linked = (
        db.query(EmailMessage)
        .filter(EmailMessage.application_id == app.id, EmailMessage.user_id == current_user.id)
        .order_by(EmailMessage.received_at.desc().nullslast(), EmailMessage.id.desc())
        .all()
    )
    from ..services.email_service import serialize_message

    out = _to_out(app).model_dump()
    out["history"] = history
    out["linked_emails"] = [
        {
            "id": m.id,
            "subject": m.subject,
            "sender": m.sender,
            "received_at": m.received_at,
            "classification": m.classification,
            "confidence_band": m.confidence_band,
            "status": m.status,
            "platform": m.platform,
        }
        for m in linked
    ]
    return ApplicationDetailOut(**out)


@router.get("/applications/{app_id}/history", response_model=list[ApplicationEventOut])
def application_history(
    app_id: int,
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
):
    app = _owned_query(db, current_user.id).filter(Application.id == app_id).first()
    if not app:
        raise HTTPException(status_code=404, detail="Application not found")
    events = (
        db.query(ApplicationEvent)
        .filter(ApplicationEvent.application_id == app.id, ApplicationEvent.user_id == current_user.id)
        .order_by(ApplicationEvent.occurred_at.asc(), ApplicationEvent.id.asc())
        .all()
    )
    if not events:
        return [
            {
                "id": 0,
                "application_id": app.id,
                "event_type": "created",
                "previous_status": "",
                "new_status": app.status,
                "source": app.origin or "manual",
                "email_message_id": None,
                "note": "Application record created.",
                "occurred_at": app.created_at,
                "created_at": app.created_at,
            }
        ]
    return [serialize_event(e) for e in events]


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
        for field, incoming in (
            ("company", payload.company.strip()),
            ("location", payload.location.strip()),
            ("source", payload.source.strip()),
            ("job_id", payload.job_id.strip()),
            ("job_description", payload.job_description),
            ("employment_type", payload.employment_type.strip()),
            ("salary_text", payload.salary_text.strip()),
            ("resume_used", payload.resume_used.strip()),
            ("cover_letter", payload.cover_letter),
            ("recruiter_name", payload.recruiter_name.strip()),
            ("recruiter_email", payload.recruiter_email.strip()),
            ("next_action", payload.next_action.strip()),
            ("interview_date", payload.interview_date.strip()),
            ("assessment_deadline", payload.assessment_deadline.strip()),
        ):
            if incoming and not str(getattr(existing, field) or "").strip():
                setattr(existing, field, incoming)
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
    if raw_origin in {"manual", "discovery", "automation", "email", "csv"}:
        data["origin"] = raw_origin
    elif payload.job_id.strip() or payload.source.strip().lower() in {"remotive", "arbeitnow", "jobicy", "analysis"}:
        data["origin"] = "discovery"
    else:
        data["origin"] = "manual"
    for field in (
        "title", "company", "location", "source", "job_id", "employment_type", "salary_text",
        "resume_used", "recruiter_name", "recruiter_email", "next_action", "interview_date",
        "assessment_deadline",
    ):
        data[field] = str(data.get(field) or "").strip()
    data["url"] = norm_url
    data["applied_date"] = applied_date
    data["deadline_date"] = deadline_date
    data["follow_up_date"] = follow_up_date

    app = Application(user_id=current_user.id, **data)
    db.add(app)
    db.flush()
    add_application_event(
        db,
        application=app,
        event_type="created",
        previous_status="",
        new_status=app.status,
        source=app.origin or "manual",
        note="Application record created.",
        occurred_at=app.created_at or datetime.now(timezone.utc),
    )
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
    nullable_fields = {"match_score"}
    invalid_null_fields = sorted(
        field for field, value in updates.items()
        if value is None and field not in nullable_fields
    )
    if invalid_null_fields:
        raise HTTPException(
            status_code=422,
            detail="These fields cannot be null: " + ", ".join(invalid_null_fields) + ".",
        )
    if "origin" in updates:
        origin = (updates["origin"] or "").strip().lower()
        if origin not in {"manual", "discovery", "automation", "email", "csv"}:
            raise HTTPException(status_code=422, detail="Unsupported application origin.")
        updates["origin"] = origin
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

    previous_status = app.status
    old_follow_done = bool(app.follow_up_done)
    changed_fields: list[str] = []
    for field, value in updates.items():
        if field in {
            "title", "company", "location", "employment_type", "salary_text", "resume_used",
            "recruiter_name", "recruiter_email", "next_action", "interview_date", "assessment_deadline",
            "job_id", "source",
        } and isinstance(value, str):
            value = value.strip()
        if getattr(app, field, None) != value:
            changed_fields.append(field)
        setattr(app, field, value)

    if "status" in updates and updates["status"] != previous_status:
        add_application_event(
            db,
            application=app,
            event_type="status_change",
            previous_status=previous_status,
            new_status=updates["status"],
            source="manual",
            note=f"Status changed from {previous_status} to {updates['status']}.",
        )
    if "follow_up_done" in updates and bool(updates["follow_up_done"]) != old_follow_done:
        add_application_event(
            db,
            application=app,
            event_type="follow_up_completed" if updates["follow_up_done"] else "follow_up_reopened",
            previous_status=previous_status,
            new_status=app.status,
            source="manual",
            note="Follow-up marked complete." if updates["follow_up_done"] else "Follow-up reopened.",
        )
    other_changed = [f for f in changed_fields if f not in {"status", "follow_up_done"}]
    if other_changed:
        add_application_event(
            db,
            application=app,
            event_type="updated",
            previous_status=previous_status,
            new_status=app.status,
            source="manual",
            note="Updated fields: " + ", ".join(sorted(other_changed)) + ".",
        )
    app.updated_at = datetime.now(timezone.utc)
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
    db.query(ApplicationEvent).filter(
        ApplicationEvent.application_id == app.id,
        ApplicationEvent.user_id == current_user.id,
    ).delete(synchronize_session=False)
    db.query(EmailMessage).filter(
        EmailMessage.application_id == app.id,
        EmailMessage.user_id == current_user.id,
    ).update({EmailMessage.application_id: None}, synchronize_session=False)
    db.query(AutomationQueueItem).filter(
        AutomationQueueItem.application_id == app.id,
        AutomationQueueItem.user_id == current_user.id,
    ).update({AutomationQueueItem.application_id: None}, synchronize_session=False)
    db.delete(app)
    db.commit()
    return {"deleted": True, "id": app_id}


def _read_csv_rows(raw: bytes) -> tuple[list[dict[str, str]], list[str]]:
    if not raw:
        raise HTTPException(status_code=400, detail="CSV file is empty.")
    if len(raw) > MAX_CSV_BYTES:
        raise HTTPException(status_code=400, detail="CSV file is too large. Maximum size is 1 MB.")
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        try:
            text = raw.decode("latin-1")
        except Exception as exc:
            raise HTTPException(status_code=400, detail="CSV file could not be decoded.") from exc
    reader = csv.DictReader(io.StringIO(text, newline=""))
    if not reader.fieldnames:
        raise HTTPException(status_code=400, detail="CSV file needs a header row.")
    normalized_headers: dict[str, str] = {}
    for header in reader.fieldnames:
        key = re.sub(r"[\s\-]+", "_", (header or "").strip().lower())
        canonical = CSV_HEADER_ALIASES.get(key)
        if canonical and canonical not in normalized_headers:
            normalized_headers[header] = canonical
    if "title" not in normalized_headers.values():
        raise HTTPException(status_code=400, detail="CSV header must include a title or role column.")
    rows: list[dict[str, str]] = []
    for index, raw_row in enumerate(reader, start=2):
        if index - 1 > MAX_CSV_ROWS:
            raise HTTPException(status_code=400, detail=f"CSV import supports at most {MAX_CSV_ROWS} rows.")
        if raw_row is None:
            continue
        mapped: dict[str, str] = {}
        for original, canonical in normalized_headers.items():
            value = raw_row.get(original)
            mapped[canonical] = (value or "").strip() if isinstance(value, str) else ""
        mapped["_row_number"] = str(index)
        if any(value for key, value in mapped.items() if key != "_row_number"):
            rows.append(mapped)
    if not rows:
        raise HTTPException(status_code=400, detail="CSV file has no data rows.")
    return rows, []


def _parse_csv_row(raw: dict[str, str]) -> tuple[dict[str, Any], list[str]]:
    errors: list[str] = []
    title = (raw.get("title") or "").strip()[:300]
    if not title:
        errors.append("Title is required.")
    company = (raw.get("company") or "").strip()[:300]
    location = (raw.get("location") or "").strip()[:200]
    url = (raw.get("url") or "").strip()[:2000]
    norm_url = _normalized_url(url) if url else ""
    if url and not re.match(r"^https?://", url, re.I):
        errors.append("URL must start with http:// or https://.")
    raw_status = (raw.get("status") or "").strip().lower()
    status = STATUS_ALIASES.get(raw_status, raw_status)
    if not status:
        status = "applied" if (raw.get("applied_date") or "").strip() else "interested"
    if status not in set(STATUS_ALIASES.values()):
        errors.append(f"Unsupported status: {raw.get('status')}")
    dates: dict[str, str] = {}
    for field in ("applied_date", "deadline_date", "follow_up_date"):
        dates[field] = ""
        value = (raw.get(field) or "").strip()
        if value:
            if not _DATE_RE.match(value):
                errors.append(f"{field} must use YYYY-MM-DD.")
            else:
                try:
                    datetime.strptime(value, "%Y-%m-%d")
                    dates[field] = value
                except ValueError:
                    errors.append(f"{field} is not a valid calendar date.")
    match_score: int | None = None
    raw_score = (raw.get("match_score") or "").strip()
    if raw_score:
        try:
            match_score = int(float(raw_score))
            if not 0 <= match_score <= 100:
                errors.append("match_score must be between 0 and 100.")
                match_score = None
        except ValueError:
            errors.append("match_score must be a number.")
    recruiter_email = (raw.get("recruiter_email") or "").strip()[:200]
    if recruiter_email and not _EMAIL_RE.match(recruiter_email):
        errors.append("recruiter_email is not a valid email address.")
    origin = (raw.get("origin") or "").strip().lower()
    if origin not in {"manual", "discovery", "automation", "email", "csv"}:
        origin = "csv"
    if status == "applied" and not dates.get("applied_date") and not errors:
        dates["applied_date"] = _today_iso()
    data = {
        "title": title,
        "company": company,
        "location": location,
        "url": norm_url,
        "status": status if status in set(STATUS_ALIASES.values()) else "interested",
        "notes": (raw.get("notes") or "")[:10000],
        "source": (raw.get("source") or "csv")[:100],
        "origin": origin,
        "job_id": (raw.get("job_id") or "")[:200],
        "job_description": (raw.get("job_description") or "")[:30000],
        "match_score": match_score,
        "applied_date": dates["applied_date"],
        "deadline_date": dates["deadline_date"],
        "follow_up_date": dates["follow_up_date"],
        "employment_type": (raw.get("employment_type") or "")[:80],
        "salary_text": (raw.get("salary_text") or "")[:300],
        "resume_used": (raw.get("resume_used") or "")[:300],
        "cover_letter": (raw.get("cover_letter") or "")[:30000],
        "recruiter_name": (raw.get("recruiter_name") or "")[:200],
        "recruiter_email": recruiter_email,
        "next_action": (raw.get("next_action") or "")[:500],
        "interview_date": (raw.get("interview_date") or "")[:64],
        "assessment_deadline": (raw.get("assessment_deadline") or "")[:64],
        "follow_up_done": False,
    }
    return data, errors


def _find_existing_duplicate(db: Session, user_id: int, data: dict[str, Any]) -> Application | None:
    apps = _owned_query(db, user_id).all()
    url = data.get("url") or ""
    if url:
        for app in apps:
            if app.url and _normalized_url(app.url) == url:
                return app
    norm_title = _clean_norm(data.get("title"))
    norm_company = _clean_norm(data.get("company"))
    if norm_title and norm_company:
        for app in apps:
            if _clean_norm(app.title) == norm_title and _clean_norm(app.company) == norm_company:
                return app
    return None


def _import_key(data: dict[str, Any]) -> str:
    url = data.get("url") or ""
    if url:
        return f"url:{url}"
    return f"tc:{_clean_norm(data.get('title'))}|{_clean_norm(data.get('company'))}"


@router.post("/applications/import", response_model=CSVImportResponse)
async def import_applications_csv(
    file: UploadFile = File(...),
    dry_run: bool = Query(default=True),
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
) -> CSVImportResponse:
    raw = await file.read(MAX_CSV_BYTES + 1)
    rows, _ = _read_csv_rows(raw)
    results: list[CSVImportRowResult] = []
    seen_keys: set[str] = set()
    created = 0
    updated = 0
    skipped = 0
    error_rows = 0
    for raw_row in rows:
        row_number = int(raw_row.get("_row_number") or 0)
        data, errors = _parse_csv_row(raw_row)
        if errors:
            error_rows += 1
            results.append(
                CSVImportRowResult(
                    row_number=row_number,
                    valid=False,
                    action="error",
                    errors=errors,
                    data=data,
                )
            )
            continue
        key = _import_key(data)
        existing = _find_existing_duplicate(db, current_user.id, data)
        if existing:
            skipped += 1
            results.append(
                CSVImportRowResult(
                    row_number=row_number,
                    valid=True,
                    action="skip_duplicate",
                    errors=["Already tracked; existing record was preserved."],
                    duplicate_existing=True,
                    existing_application_id=existing.id,
                    data=data,
                )
            )
            seen_keys.add(key)
            continue
        if key in seen_keys:
            skipped += 1
            results.append(
                CSVImportRowResult(
                    row_number=row_number,
                    valid=False,
                    action="skip_duplicate",
                    errors=["Duplicate row within this CSV file."],
                    duplicate_existing=False,
                    data=data,
                )
            )
            continue
        seen_keys.add(key)
        if dry_run:
            results.append(CSVImportRowResult(row_number=row_number, valid=True, action="create", data=data))
        else:
            app = Application(user_id=current_user.id, **data)
            db.add(app)
            db.flush()
            add_application_event(
                db,
                application=app,
                event_type="imported",
                previous_status="",
                new_status=app.status,
                source="csv",
                note=f"Imported from CSV ({file.filename or 'upload.csv'}).",
                occurred_at=app.created_at or datetime.now(timezone.utc),
            )
            created += 1
            results.append(
                CSVImportRowResult(
                    row_number=row_number,
                    valid=True,
                    action="create",
                    data={**data, "id": app.id},
                )
            )
    if not dry_run and created:
        db.commit()
    valid_rows = sum(1 for r in results if r.valid and r.action in {"create", "update_existing"})
    if dry_run:
        created = 0
    return CSVImportResponse(
        dry_run=dry_run,
        total_rows=len(results),
        valid_rows=valid_rows,
        created=created,
        updated=updated,
        skipped_duplicates=skipped,
        error_rows=error_rows,
        rows=results,
        errors=[],
    )
