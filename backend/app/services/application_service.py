"""Shared application lifecycle helpers: status ordering and timeline events."""

from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy.orm import Session

from ..models.db_models import Application, ApplicationEvent, utcnow

STATUS_RANK: dict[str, int] = {
    "interested": 0,
    "preparing": 0,
    "saved": 0,
    "queued": 0,
    "manual_review": 0,
    "applied": 1,
    "no_response": 1,
    "application_received": 2,
    "assessment": 3,
    "interview": 4,
    "shortlisted": 5,
    "offer": 6,
    "rejected": 7,
    "withdrawn": 7,
    "failed": 7,
}

TERMINAL_STATUSES = {"rejected", "withdrawn", "failed"}
INTERESTED_STATUSES = {"interested", "preparing", "saved", "queued", "manual_review"}
SUBMITTED_STATUSES = {
    "applied",
    "application_received",
    "assessment",
    "interview",
    "shortlisted",
    "offer",
    "rejected",
    "withdrawn",
    "no_response",
}
RESPONDED_STATUSES = {"application_received", "assessment", "interview", "shortlisted", "offer", "rejected"}
PENDING_RESPONSE_STATUSES = {"applied", "no_response"}
INACTIVE_STATUSES = {"rejected", "withdrawn", "failed"}


def status_rank(status: str | None) -> int:
    return STATUS_RANK.get((status or "").strip().lower(), 0)


def should_advance_status(current_status: str, new_status: str) -> bool:
    """Never replace a more advanced stage with an older confirmation email."""
    current = (current_status or "").strip().lower()
    new = (new_status or "").strip().lower()
    if not new or new == current:
        return False
    if current in TERMINAL_STATUSES:
        return False
    return status_rank(new) > status_rank(current)


def add_application_event(
    db: Session,
    *,
    application: Application,
    event_type: str,
    previous_status: str = "",
    new_status: str = "",
    source: str = "manual",
    email_message_id: int | None = None,
    note: str = "",
    occurred_at: datetime | None = None,
) -> ApplicationEvent:
    event = ApplicationEvent(
        user_id=application.user_id,
        application_id=application.id,
        event_type=event_type,
        previous_status=previous_status or "",
        new_status=new_status or "",
        source=source or "manual",
        email_message_id=email_message_id,
        note=(note or "")[:4000],
        occurred_at=occurred_at or utcnow(),
    )
    db.add(event)
    return event


def parse_iso_datetime(value: str | datetime | None) -> datetime | None:
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    raw = str(value).strip()
    if not raw:
        return None
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def serialize_event(event: ApplicationEvent) -> dict:
    return {
        "id": event.id,
        "application_id": event.application_id,
        "event_type": event.event_type,
        "previous_status": event.previous_status or "",
        "new_status": event.new_status or "",
        "source": event.source or "manual",
        "email_message_id": event.email_message_id,
        "note": event.note or "",
        "occurred_at": event.occurred_at,
        "created_at": event.created_at,
    }
