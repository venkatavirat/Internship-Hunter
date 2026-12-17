import json
import re
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from sqlalchemy import func
from sqlalchemy.orm import Session

from ..models.db_models import Application, AutomationLog, AutomationRun, AutomationSettings, JobListing, Profile, utcnow
from .analysis_service import analyze_job
from .job_service import search_jobs_detailed


def _norm(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").strip().lower())


def job_dedupe_key(source: str, title: str, company: str, url: str) -> str:
    if url:
        return f"url::{_norm(url)}"
    return f"{_norm(source)}::{_norm(title)}::{_norm(company)}"


def _safe_json(data: object) -> str:
    return json.dumps(data, ensure_ascii=False, default=str)


def get_or_create_settings(db: Session, user_id: int | None = None) -> AutomationSettings:
    if user_id is not None:
        settings = (
            db.query(AutomationSettings)
            .filter(AutomationSettings.user_id == user_id)
            .order_by(AutomationSettings.id.asc())
            .first()
        )
        if not settings:
            orphan = (
                db.query(AutomationSettings)
                .filter(AutomationSettings.user_id.is_(None))
                .order_by(AutomationSettings.id.asc())
                .first()
            )
            if orphan:
                orphan.user_id = user_id
                db.add(orphan)
                db.commit()
                db.refresh(orphan)
                return orphan
            settings = AutomationSettings(user_id=user_id)
            db.add(settings)
            db.commit()
            db.refresh(settings)
        return settings

    settings = db.query(AutomationSettings).order_by(AutomationSettings.updated_at.desc(), AutomationSettings.id.asc()).first()
    if not settings:
        settings = AutomationSettings(id=1)
        db.add(settings)
        db.commit()
        db.refresh(settings)
    return settings


def get_or_create_profile(db: Session, user_id: int | None = None) -> Profile:
    query = db.query(Profile)
    if user_id is not None:
        query = query.filter(Profile.user_id == user_id)
    profile = query.order_by(Profile.id.asc()).first()
    if not profile:
        profile = Profile(user_id=user_id)
        db.add(profile)
        db.commit()
        db.refresh(profile)
    return profile


def log_event(
    db: Session,
    *,
    run_id: int | None,
    level: str,
    event: str,
    message: str,
    job_key: str = "",
    user_id: int | None = None,
) -> None:
    db.add(
        AutomationLog(
            user_id=user_id,
            run_id=run_id,
            level=level,
            event=event,
            message=message[:4000],
            job_key=job_key[:300],
        )
    )
    db.commit()


def _contains_any(haystack: str, csv: str) -> bool:
    items = [_norm(x) for x in (csv or "").split(",") if _norm(x)]
    return any(item in haystack for item in items)


def _passes_preferences(job: JobListing, settings: AutomationSettings) -> tuple[bool, str]:
    hay = _norm(" ".join([job.title, job.company, job.location, job.description, job.tags]))
    if settings.allowed_locations and not _contains_any(hay, settings.allowed_locations):
        return False, "Location not in allowed locations"
    if settings.allowed_roles and not _contains_any(hay, settings.allowed_roles):
        return False, "Role not in allowed roles"
    if settings.excluded_companies and _contains_any(_norm(job.company), settings.excluded_companies):
        return False, "Company is excluded"
    return True, ""


@dataclass
class RunStats:
    discovered: int = 0
    evaluated: int = 0
    queued: int = 0
    submitted: int = 0
    failed: int = 0


def _run_gate(settings: AutomationSettings, kind: str) -> tuple[str, str] | None:
    if settings.emergency_stop:
        return "stopped", "Emergency stop is enabled."
    if settings.paused:
        return "skipped", "Automation is paused."
    if kind == "scheduled" and not settings.enabled:
        return "skipped", "Automation is disabled; scheduled discovery was not run."
    return None


async def run_discovery_and_automation(
    db: Session,
    *,
    query: str,
    limit: int,
    kind: str = "manual",
    user_id: int | None = None,
) -> AutomationRun:
    settings = get_or_create_settings(db, user_id=user_id)
    effective_user_id = user_id if user_id is not None else settings.user_id
    profile = get_or_create_profile(db, user_id=effective_user_id)
    run = AutomationRun(user_id=effective_user_id, kind=kind, status="running")
    db.add(run)
    db.commit()
    db.refresh(run)
    stats = RunStats()

    try:
        gate = _run_gate(settings, kind)
        if gate:
            run.status, run.message = gate
            run.finished_at = utcnow()
            db.add(run)
            db.commit()
            db.refresh(run)
            log_event(db, run_id=run.id, level="warning", event=run.status, message=run.message, user_id=effective_user_id)
            return run

        results, warnings = await search_jobs_detailed(query, limit=limit)
        stats.discovered = len(results)
        for warning in warnings:
            log_event(db, run_id=run.id, level="warning", event="source_warning", message=warning, user_id=effective_user_id)

        interrupted: tuple[str, str] | None = None
        for job in results:
            db.refresh(settings)
            interrupted = _run_gate(settings, kind)
            if interrupted:
                break

            dedupe = job_dedupe_key(job.source, job.title, job.company, job.url)
            existing = db.query(JobListing).filter(JobListing.dedupe_key == dedupe).first()
            if existing:
                listing = existing
            else:
                listing = JobListing(
                    dedupe_key=dedupe,
                    external_id=job.id,
                    source=job.source,
                    title=job.title,
                    company=job.company,
                    location=job.location,
                    url=job.url,
                    description=job.description,
                    tags=",".join(job.tags[:20]),
                    posted_at=job.posted_at,
                    job_type=job.job_type,
                )
                db.add(listing)
                db.commit()
                db.refresh(listing)

            ok, reason = _passes_preferences(listing, settings)
            if not ok:
                listing.status = "ineligible"
                listing.eligibility = reason
                db.add(listing)
                db.commit()
                log_event(db, run_id=run.id, level="info", event="skipped_preference", message=reason, job_key=listing.dedupe_key, user_id=effective_user_id)
                continue

            # Skip already-applied duplicates for this user.
            app_query = db.query(Application).filter(Application.url == listing.url, Application.url != "", Application.status.in_(["applied"]))
            if effective_user_id is not None:
                app_query = app_query.filter(Application.user_id == effective_user_id)
            existing_app = app_query.first()
            if existing_app:
                listing.status = "applied"
                listing.eligibility = "Duplicate prevented: already applied"
                db.add(listing)
                db.commit()
                continue

            # AI evaluation only for promising/new listings.
            if listing.match_score is None or not listing.evaluation_json:
                try:
                    analysis = await analyze_job(
                        job_description=f"Title: {listing.title}\nCompany: {listing.company}\nLocation: {listing.location}\n\n{listing.description}",
                        resume_text=profile.resume_text,
                        skills=profile.skills,
                        interests=profile.interests,
                    )
                    stats.evaluated += 1
                    listing.match_score = analysis.suitability.score
                    listing.evaluation_json = _safe_json(analysis.model_dump())
                    verdict = (analysis.suitability.verdict or "").lower()
                    gaps = " ".join(analysis.suitability.gaps).lower()
                    if listing.match_score < settings.min_match_score:
                        listing.status = "ineligible"
                        listing.eligibility = f"Below min match score ({settings.min_match_score})"
                    elif any(word in gaps for word in ["not eligible", "work authorization", "graduation", "visa required"]):
                        listing.status = "manual_review"
                        listing.eligibility = "Potential eligibility/authorization concern; manual review required"
                    elif "weak" in verdict:
                        listing.status = "ineligible"
                        listing.eligibility = "Weak match"
                    else:
                        listing.status = "eligible"
                        listing.eligibility = "Eligible by configured score/profile rules"
                    db.add(listing)
                    db.commit()
                except Exception as exc:
                    stats.failed += 1
                    listing.status = "manual_review"
                    listing.eligibility = "AI evaluation unavailable"
                    db.add(listing)
                    db.commit()
                    log_event(db, run_id=run.id, level="warning", event="ai_eval_failed", message=f"AI evaluation failed: {type(exc).__name__}", job_key=listing.dedupe_key, user_id=effective_user_id)
                    continue

            db.refresh(settings)
            interrupted = _run_gate(settings, kind)
            if interrupted:
                break

            # Queue eligible listings when automation is enabled.
            if settings.enabled and not settings.paused and listing.status == "eligible":
                # daily limit based on applications created as applied/submitted today
                today_start = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
                limit_query = db.query(func.count(Application.id)).filter(Application.created_at >= today_start, Application.status.in_(["applied", "queued", "manual_review"]))
                if effective_user_id is not None:
                    limit_query = limit_query.filter(Application.user_id == effective_user_id)
                applied_today = limit_query.scalar() or 0
                if applied_today >= settings.daily_limit:
                    log_event(db, run_id=run.id, level="warning", event="daily_limit", message="Daily application limit reached; leaving remaining jobs eligible.", user_id=effective_user_id)
                    break

                tracker_query = db.query(Application).filter(Application.url == listing.url, Application.url != "")
                if effective_user_id is not None:
                    tracker_query = tracker_query.filter(Application.user_id == effective_user_id)
                existing_tracker = tracker_query.first()
                if not existing_tracker:
                    note = "Queued by automation. Real submission requires a permitted form workflow; mock mode records no external submission."
                    db.add(Application(
                        user_id=effective_user_id,
                        job_id=listing.external_id,
                        source=listing.source,
                        title=listing.title,
                        company=listing.company,
                        location=listing.location,
                        url=listing.url,
                        status="queued" if settings.mode == "manual_review_only" else "manual_review",
                        notes=note,
                        job_description=listing.description,
                        match_score=listing.match_score,
                    ))
                    listing.status = "queued"
                    stats.queued += 1
                    db.add(listing)
                    db.commit()
                    log_event(db, run_id=run.id, level="info", event="queued", message="Application queued for review/submission workflow.", job_key=listing.dedupe_key, user_id=effective_user_id)

        run.status = interrupted[0] if interrupted else "completed"
        run.discovered = stats.discovered
        run.evaluated = stats.evaluated
        run.queued = stats.queued
        run.submitted = stats.submitted
        run.failed = stats.failed
        run.message = interrupted[1] if interrupted else "Discovery/evaluation run completed."
        run.finished_at = utcnow()
        db.add(run)
        db.commit()
        db.refresh(run)
        level = "warning" if interrupted else "info"
        log_event(db, run_id=run.id, level=level, event=run.status, message=run.message, user_id=effective_user_id)
        return run
    except Exception as exc:
        run.status = "failed"
        run.discovered = stats.discovered
        run.evaluated = stats.evaluated
        run.queued = stats.queued
        run.submitted = stats.submitted
        run.failed = stats.failed + 1
        run.message = f"Run failed: {type(exc).__name__}"
        run.finished_at = utcnow()
        db.add(run)
        db.commit()
        db.refresh(run)
        log_event(db, run_id=run.id, level="error", event="failed", message=run.message, user_id=effective_user_id)
        return run


def build_status(db: Session, user_id: int | None = None) -> dict:
    settings = get_or_create_settings(db, user_id=user_id)
    effective_user_id = user_id if user_id is not None else settings.user_id

    run_query = db.query(AutomationRun)
    app_query = db.query(Application)
    log_query = db.query(AutomationLog)
    if effective_user_id is not None:
        run_query = run_query.filter(AutomationRun.user_id == effective_user_id)
        app_query = app_query.filter(Application.user_id == effective_user_id)
        log_query = log_query.filter(AutomationLog.user_id == effective_user_id)

    last_run = run_query.order_by(AutomationRun.id.desc()).first()
    counts = {
        "saved": app_query.filter(Application.status == "saved").count(),
        "queued": app_query.filter(Application.status == "queued").count(),
        "manual_review": app_query.filter(Application.status == "manual_review").count(),
        "applied": app_query.filter(Application.status == "applied").count(),
        "failed": app_query.filter(Application.status == "failed").count(),
    }
    queue_size = db.query(func.count(JobListing.id)).filter(JobListing.status.in_(["eligible", "queued"])).scalar() or 0
    recent_logs = log_query.order_by(AutomationLog.id.desc()).limit(20).all()
    worker_note = (
        "Cloud-safe discovery/evaluation runs are available. Browser auto-submit is limited to local/mock flows and "
        "requires explicit human-permitted targets; no real external applications were submitted by this build."
    )
    return {
        "settings": settings,
        "last_run": last_run,
        "counts": counts,
        "queue_size": queue_size,
        "recent_logs": recent_logs,
        "worker_note": worker_note,
    }
