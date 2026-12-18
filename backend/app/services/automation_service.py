import asyncio
import json
import re
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..models.db_models import (
    Application,
    AutomationLog,
    AutomationQueueItem,
    AutomationRun,
    AutomationSettings,
    JobListing,
    Profile,
    ProfileExtra,
    utcnow,
)
from .analysis_service import analyze_job
from .job_service import job_dedupe_key as canonical_job_dedupe_key, search_jobs_detailed
from .job_sources.common import normalize_url
from .matching_service import compute_match

SCHEDULE_INTERVALS_SECONDS: dict[str, int | None] = {
    "manual": None,
    "every_6h": 6 * 3600,
    "every_12h": 12 * 3600,
    "daily": 24 * 3600,
    "weekly": 7 * 24 * 3600,
}


def _norm(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").strip().lower())


def _as_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def validate_timezone(tz_name: str | None) -> str:
    cleaned = (tz_name or "").strip() or "UTC"
    try:
        ZoneInfo(cleaned)
    except ZoneInfoNotFoundError as exc:
        raise ValueError(f"Unknown timezone: {cleaned}") from exc
    return cleaned


def _today_start_utc(tz_name: str | None) -> datetime:
    try:
        tz = ZoneInfo((tz_name or "").strip() or "UTC")
    except Exception:
        tz = timezone.utc
    now_local = datetime.now(tz)
    local_midnight = now_local.replace(hour=0, minute=0, second=0, microsecond=0)
    return local_midnight.astimezone(timezone.utc)


def job_dedupe_key(source: str, title: str, company: str, url: str) -> str:
    return canonical_job_dedupe_key(source, title, company, url)


def _safe_json(data: object) -> str:
    return json.dumps(data, ensure_ascii=False, default=str)


def _load_json_list(raw: str | None) -> list[str]:
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, list):
            return [str(x) for x in parsed if str(x).strip()]
    except Exception:
        pass
    return []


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


def _get_profile_context(db: Session, user_id: int | None) -> tuple[Profile, ProfileExtra | None]:
    profile = get_or_create_profile(db, user_id=user_id)
    extra = db.query(ProfileExtra).filter(ProfileExtra.profile_id == profile.id).first()
    return profile, extra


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


def _resolve_query(raw_query: str, settings: AutomationSettings, profile: Profile) -> str:
    q = (raw_query or "").strip()
    if q:
        return q
    default_q = (getattr(settings, "default_query", "") or "").strip()
    if default_q:
        return default_q
    for token in re.split(r"[,\n;]+", profile.interests or ""):
        cleaned = token.strip()
        if cleaned:
            return cleaned[:100]
    return "software engineering intern"


def _find_duplicate_tracker_or_queue(
    db: Session,
    *,
    user_id: int | None,
    url: str,
    title: str,
    company: str,
) -> tuple[bool, str]:
    norm_u = normalize_url(url) if url else ""
    norm_title = _norm(title)
    norm_company = _norm(company)

    app_query = db.query(Application)
    queue_query = db.query(AutomationQueueItem)
    if user_id is not None:
        app_query = app_query.filter(Application.user_id == user_id)
        queue_query = queue_query.filter(AutomationQueueItem.user_id == user_id)

    for existing_app in app_query.all():
        app_url = normalize_url(existing_app.url) if existing_app.url else ""
        if norm_u and app_url and app_url == norm_u:
            return True, f"Already in tracker ({existing_app.status})"
        if not norm_u and norm_title and norm_company:
            if _norm(existing_app.title) == norm_title and _norm(existing_app.company) == norm_company:
                return True, f"Already in tracker ({existing_app.status})"

    for existing_q in queue_query.all():
        q_url = normalize_url(existing_q.url) if existing_q.url else ""
        if norm_u and q_url and q_url == norm_u:
            return True, f"Already in review queue ({existing_q.status})"
        if not norm_u and norm_title and norm_company:
            if _norm(existing_q.title) == norm_title and _norm(existing_q.company) == norm_company:
                return True, f"Already in review queue ({existing_q.status})"

    return False, ""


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
    freq = (getattr(settings, "schedule_frequency", "daily") or "daily").strip()
    if kind == "scheduled" and freq == "manual":
        return "skipped", "Scheduled runs are disabled while schedule frequency is set to manual."
    return None


def _schedule_cooldown_gate(
    db: Session,
    *,
    settings: AutomationSettings,
    kind: str,
    user_id: int | None,
) -> tuple[str, str] | None:
    if kind != "scheduled":
        return None
    freq = (getattr(settings, "schedule_frequency", "daily") or "daily").strip()
    interval = SCHEDULE_INTERVALS_SECONDS.get(freq)
    if not interval:
        return None
    query = db.query(AutomationRun).filter(
        AutomationRun.kind == "scheduled",
        AutomationRun.status == "completed",
        AutomationRun.finished_at.isnot(None),
    )
    if user_id is not None:
        query = query.filter(AutomationRun.user_id == user_id)
    prev = query.order_by(AutomationRun.id.desc()).first()
    if not prev or not prev.finished_at:
        return None
    finished = _as_utc(prev.finished_at)
    if finished is None:
        return None
    elapsed = (utcnow() - finished).total_seconds()
    # Allow a 30-minute tolerance window so slightly early cron triggers do not misfire.
    cooldown = max(interval - 1800, 0)
    if elapsed < cooldown:
        return "skipped", f"Scheduled interval ({freq}) not yet elapsed since last completed scheduled run."
    return None


async def _evaluate_listing_for_user(
    listing: JobListing,
    profile: Profile,
    extra: ProfileExtra | None,
) -> tuple[int, str, list[str], list[str], list[str], str, str, bool]:
    """Evaluate listing with primary analyzer and resilient deterministic fallback.

    Returns (score, verdict, gaps, matched_skills, missing_skills, eval_json, analysis_mode, used_fallback).
    """
    profile_kwargs = {
        "job_description": f"Title: {listing.title}\nCompany: {listing.company}\nLocation: {listing.location}\n\n{listing.description}",
        "resume_text": profile.resume_text or "",
        "skills": profile.skills or "",
        "interests": profile.interests or "",
        "education": profile.education or "",
        "location": profile.location or "",
        "projects": extra.projects if extra else "",
        "experience": extra.experience if extra else "",
        "certifications": extra.certifications if extra else "",
    }
    try:
        try:
            analysis = await analyze_job(**profile_kwargs)
        except TypeError:
            # Compatibility with simplified test fakes expecting only the original kwargs.
            analysis = await analyze_job(
                job_description=profile_kwargs["job_description"],
                resume_text=profile_kwargs["resume_text"],
                skills=profile_kwargs["skills"],
                interests=profile_kwargs["interests"],
            )
        suitability = getattr(analysis, "suitability", None)
        score = int(getattr(suitability, "score", 0) or 0)
        verdict = str(getattr(suitability, "verdict", "") or "").lower()
        gaps = [str(g) for g in (getattr(suitability, "gaps", []) or [])]
        eligibility_concerns = [str(c) for c in (getattr(analysis, "eligibility_concerns", []) or [])]
        gaps_combined = gaps + eligibility_concerns
        matched_skills = []
        missing_skills = []
        for item in (getattr(suitability, "skill_gap_analysis", []) or []):
            skill_name = str(getattr(item, "skill", "") or "").strip()
            item_status = str(getattr(item, "status", "") or "").strip().lower()
            if not skill_name:
                continue
            if item_status == "matched":
                matched_skills.append(skill_name)
            elif item_status in {"missing", "partial"}:
                missing_skills.append(skill_name)
        mode = str(getattr(analysis, "analysis_mode", "") or ("ai" if getattr(analysis, "ai_used", False) else "rule_based"))
        dumped = analysis.model_dump() if hasattr(analysis, "model_dump") else {"suitability": {"score": score, "verdict": verdict}}
        return score, verdict, gaps_combined, matched_skills, missing_skills, _safe_json(dumped), mode, False
    except Exception:
        det = compute_match(
            {
                "skills": profile.skills or "",
                "resume_text": profile.resume_text or "",
                "interests": profile.interests or "",
                "education": profile.education or "",
                "location": profile.location or "",
                "projects": extra.projects if extra else "",
                "experience": extra.experience if extra else "",
                "certifications": extra.certifications if extra else "",
            },
            {
                "title": listing.title or "",
                "company": listing.company or "",
                "location": listing.location or "",
                "description": listing.description or "",
                "tags": listing.tags or "",
                "job_type": listing.job_type or "",
            },
        )
        score = int(det.get("overall_score") or 0)
        category = str(det.get("match_category") or "partial_match").replace("_", " ")
        matched_skills = list(det.get("matching_skills") or [])
        missing_skills = list(det.get("missing_required_skills") or []) + list(det.get("missing_preferred_skills") or [])
        concerns = list(det.get("eligibility_concerns") or [])
        return score, category, concerns, matched_skills, missing_skills, _safe_json(det), "rule_based", True


def _build_selection_reason(
    *,
    score: int,
    min_score: int,
    verdict: str,
    matched_skills: list[str],
    location: str,
    analysis_mode: str,
) -> str:
    parts = [f"Score {score}/100 (min {min_score})"]
    if verdict:
        parts.append(verdict)
    if matched_skills:
        parts.append(f"Matched skills: {', '.join(matched_skills[:5])}")
    if location:
        parts.append(f"Location: {location}")
    mode_tag = "AI + rules" if analysis_mode == "ai" else "Rule-based match"
    parts.append(mode_tag)
    return " · ".join(parts)


_RUN_LOCKS: dict[int, asyncio.Lock] = {}


def _user_run_lock(user_key: int) -> asyncio.Lock:
    lock = _RUN_LOCKS.get(user_key)
    if lock is None:
        lock = asyncio.Lock()
        _RUN_LOCKS[user_key] = lock
    return lock


async def run_discovery_and_automation(
    db: Session,
    *,
    query: str,
    limit: int,
    kind: str = "manual",
    user_id: int | None = None,
) -> AutomationRun:
    """Run discovery for one user with an in-process lock and duplicate guard."""
    settings = get_or_create_settings(db, user_id=user_id)
    effective_user_id = user_id if user_id is not None else settings.user_id
    lock_key = effective_user_id if effective_user_id is not None else 0
    lock = _user_run_lock(lock_key)
    if lock.locked():
        dup_run = AutomationRun(
            user_id=effective_user_id,
            kind=kind,
            status="skipped",
            message="Skipped duplicate run: another run is already in progress.",
            finished_at=utcnow(),
        )
        db.add(dup_run)
        db.commit()
        db.refresh(dup_run)
        log_event(db, run_id=dup_run.id, level="warning", event="duplicate_run_skipped", message=dup_run.message, user_id=effective_user_id)
        return dup_run
    async with lock:
        return await _run_discovery_locked(db, query=query, limit=limit, kind=kind, user_id=user_id)


async def run_scheduled_discovery_for_all_users(
    db: Session,
    *,
    query: str,
    limit: int,
) -> list[AutomationRun]:
    """Run scheduled discovery for every user that has automation settings.

    Each user is processed in an isolated run. A failure for one user is recorded
    on that user's run and does not stop the remaining users.
    """
    settings_rows = (
        db.query(AutomationSettings)
        .filter(
            AutomationSettings.enabled.is_(True),
            AutomationSettings.paused.is_(False),
            AutomationSettings.emergency_stop.is_(False),
        )
        .order_by(AutomationSettings.id.asc())
        .all()
    )
    # Keep a clear skipped record for the scheduler when nobody is eligible.
    if not settings_rows:
        latest = (
            db.query(AutomationSettings)
            .order_by(AutomationSettings.updated_at.desc(), AutomationSettings.id.asc())
            .first()
        )
        settings_rows = [latest if latest else get_or_create_settings(db, user_id=None)]
    runs: list[AutomationRun] = []
    for settings_row in settings_rows:
        owner_id = settings_row.user_id
        try:
            run = await run_discovery_and_automation(
                db,
                query=query,
                limit=limit,
                kind="scheduled",
                user_id=owner_id,
            )
        except Exception as exc:
            db.rollback()
            run = AutomationRun(
                user_id=owner_id,
                kind="scheduled",
                status="failed",
                failed=1,
                message=f"Run failed: {type(exc).__name__}",
                finished_at=utcnow(),
            )
            db.add(run)
            db.commit()
            db.refresh(run)
            try:
                log_event(db, run_id=run.id, level="error", event="failed", message=run.message, user_id=owner_id)
            except Exception:
                db.rollback()
        runs.append(run)
    return runs


def summarize_scheduled_runs(runs: list[AutomationRun]) -> dict:
    """Build a scheduler-safe summary for one or many per-user runs."""
    if len(runs) == 1:
        run = runs[0]
        return {
            "id": run.id,
            "kind": run.kind,
            "status": run.status,
            "discovered": run.discovered,
            "evaluated": run.evaluated,
            "queued": run.queued,
            "submitted": run.submitted,
            "failed": run.failed,
            "message": run.message,
            "created_at": run.created_at,
            "finished_at": run.finished_at,
        }
    statuses = [run.status for run in runs]
    if all(status == "failed" for status in statuses):
        summary_status = "failed"
    elif all(status == "skipped" for status in statuses):
        summary_status = "skipped"
    elif all(status in {"skipped", "stopped"} for status in statuses):
        summary_status = "stopped" if "stopped" in statuses else "skipped"
    else:
        summary_status = "completed"
    completed = statuses.count("completed")
    failed = statuses.count("failed")
    skipped = len(statuses) - completed - failed
    last = runs[-1]
    return {
        "id": last.id,
        "kind": "scheduled",
        "status": summary_status,
        "discovered": sum(run.discovered for run in runs),
        "evaluated": sum(run.evaluated for run in runs),
        "queued": sum(run.queued for run in runs),
        "submitted": sum(run.submitted for run in runs),
        "failed": sum(run.failed for run in runs),
        "message": f"Processed {len(runs)} users: {completed} completed, {failed} failed, {skipped} skipped/stopped.",
        "created_at": runs[0].created_at,
        "finished_at": last.finished_at,
    }


async def _run_discovery_locked(
    db: Session,
    *,
    query: str,
    limit: int,
    kind: str = "manual",
    user_id: int | None = None,
) -> AutomationRun:
    settings = get_or_create_settings(db, user_id=user_id)
    effective_user_id = user_id if user_id is not None else settings.user_id
    profile, extra = _get_profile_context(db, effective_user_id)

    # Guard against overlapping/duplicate active runs for the same user.
    cutoff = utcnow() - timedelta(minutes=5)
    active_query = db.query(AutomationRun).filter(AutomationRun.status == "running")
    if effective_user_id is not None:
        active_query = active_query.filter(AutomationRun.user_id == effective_user_id)
    existing_active = active_query.order_by(AutomationRun.id.desc()).first()
    if existing_active and (_as_utc(existing_active.created_at) or cutoff) >= cutoff:
        dup_run = AutomationRun(
            user_id=effective_user_id,
            kind=kind,
            status="skipped",
            message="Skipped duplicate run: another run is already in progress.",
            finished_at=utcnow(),
        )
        db.add(dup_run)
        db.commit()
        db.refresh(dup_run)
        log_event(db, run_id=dup_run.id, level="warning", event="duplicate_run_skipped", message=dup_run.message, user_id=effective_user_id)
        return dup_run

    run = AutomationRun(user_id=effective_user_id, kind=kind, status="running")
    db.add(run)
    db.commit()
    db.refresh(run)
    stats = RunStats()

    try:
        gate = _run_gate(settings, kind) or _schedule_cooldown_gate(
            db, settings=settings, kind=kind, user_id=effective_user_id
        )
        if gate:
            run.status, run.message = gate
            run.finished_at = utcnow()
            db.add(run)
            db.commit()
            db.refresh(run)
            log_event(db, run_id=run.id, level="warning", event=run.status, message=run.message, user_id=effective_user_id)
            return run

        effective_query = _resolve_query(query, settings, profile)
        results, warnings = await search_jobs_detailed(effective_query, limit=limit)
        stats.discovered = len(results)
        for warning in warnings:
            log_event(db, run_id=run.id, level="warning", event="source_warning", message=warning, user_id=effective_user_id)

        interrupted: tuple[str, str] | None = None
        seen_in_run: set[str] = set()
        today_start = _today_start_utc(getattr(settings, "schedule_timezone", "UTC"))

        for job in results:
            db.refresh(settings)
            interrupted = _run_gate(settings, kind)
            if interrupted:
                break

            dedupe = job_dedupe_key(job.source, job.title, job.company, job.url)
            if dedupe in seen_in_run:
                continue
            seen_in_run.add(dedupe)

            existing = db.query(JobListing).filter(JobListing.dedupe_key == dedupe).first()
            if existing:
                listing = existing
            else:
                listing = JobListing(
                    dedupe_key=dedupe[:300],
                    external_id=str(job.id or "")[:200],
                    source=str(job.source or "")[:100],
                    title=str(job.title or "")[:300],
                    company=str(job.company or "")[:300],
                    location=str(job.location or "")[:200],
                    url=str(job.url or ""),
                    description=str(job.description or ""),
                    tags=",".join(job.tags[:20])[:2000],
                    posted_at=str(job.posted_at or "")[:100],
                    job_type=str(job.job_type or "")[:100],
                )
                try:
                    with db.begin_nested():
                        db.add(listing)
                    db.commit()
                    db.refresh(listing)
                except IntegrityError:
                    db.rollback()
                    listing = db.query(JobListing).filter(JobListing.dedupe_key == dedupe).first()
                    if not listing:
                        raise

            ok, pref_reason = _passes_preferences(listing, settings)
            if not ok:
                log_event(db, run_id=run.id, level="info", event="skipped_preference", message=f"{listing.title}: {pref_reason}", job_key=listing.dedupe_key, user_id=effective_user_id)
                continue

            is_dup, dup_reason = _find_duplicate_tracker_or_queue(
                db,
                user_id=effective_user_id,
                url=listing.url,
                title=listing.title,
                company=listing.company,
            )
            if is_dup:
                log_event(db, run_id=run.id, level="info", event="duplicate_skipped", message=f"{listing.title}: {dup_reason}", job_key=listing.dedupe_key, user_id=effective_user_id)
                continue

            try:
                (
                    score,
                    verdict,
                    gaps,
                    matched_skills,
                    missing_skills,
                    eval_json,
                    analysis_mode,
                    used_fallback,
                ) = await _evaluate_listing_for_user(listing, profile, extra)
            except Exception as exc:
                stats.failed += 1
                log_event(
                    db,
                    run_id=run.id,
                    level="warning",
                    event="ai_eval_failed",
                    message=f"Evaluation failed for {listing.title}: {type(exc).__name__}",
                    job_key=listing.dedupe_key,
                    user_id=effective_user_id,
                )
                continue

            stats.evaluated += 1
            if used_fallback:
                log_event(
                    db,
                    run_id=run.id,
                    level="warning",
                    event="eval_fallback",
                    message=f"Used deterministic match fallback for {listing.title}.",
                    job_key=listing.dedupe_key,
                    user_id=effective_user_id,
                )

            gaps_lower = " ".join(gaps).lower()
            is_eligible = False
            if score < settings.min_match_score:
                log_event(
                    db,
                    run_id=run.id,
                    level="info",
                    event="below_threshold",
                    message=f"{listing.title} scored {score}/100 (below minimum {settings.min_match_score}).",
                    job_key=listing.dedupe_key,
                    user_id=effective_user_id,
                )
            elif any(word in gaps_lower for word in ["not eligible", "work authorization", "graduation", "visa required"]):
                log_event(
                    db,
                    run_id=run.id,
                    level="warning",
                    event="eligibility_flagged",
                    message=f"{listing.title}: potential eligibility/authorization mismatch.",
                    job_key=listing.dedupe_key,
                    user_id=effective_user_id,
                )
            else:
                is_eligible = True

            db.refresh(settings)
            interrupted = _run_gate(settings, kind)
            if interrupted:
                break

            if settings.enabled and not settings.paused and is_eligible:
                limit_query = db.query(func.count(AutomationQueueItem.id)).filter(
                    AutomationQueueItem.created_at >= today_start,
                )
                if effective_user_id is not None:
                    limit_query = limit_query.filter(AutomationQueueItem.user_id == effective_user_id)
                queued_today = limit_query.scalar() or 0
                if queued_today >= settings.daily_limit:
                    log_event(
                        db,
                        run_id=run.id,
                        level="warning",
                        event="daily_limit",
                        message=f"Daily limit ({settings.daily_limit}) reached; remaining jobs left unqueued.",
                        user_id=effective_user_id,
                    )
                    break

                selection_reason = _build_selection_reason(
                    score=score,
                    min_score=settings.min_match_score,
                    verdict=verdict,
                    matched_skills=matched_skills,
                    location=listing.location,
                    analysis_mode=analysis_mode,
                )
                note = f"Queued by automation. {selection_reason}"
                app_row = Application(
                    user_id=effective_user_id,
                    job_id=listing.external_id,
                    source=listing.source,
                    origin="automation",
                    title=listing.title,
                    company=listing.company,
                    location=listing.location,
                    url=listing.url,
                    status="queued" if settings.mode == "manual_review_only" else "manual_review",
                    notes=note,
                    job_description=listing.description,
                    match_score=score,
                )
                db.add(app_row)
                db.flush()

                queue_item = AutomationQueueItem(
                    user_id=effective_user_id,
                    job_listing_id=listing.id,
                    run_id=run.id,
                    external_id=listing.external_id,
                    source=listing.source,
                    title=listing.title,
                    company=listing.company,
                    location=listing.location,
                    url=listing.url,
                    description=listing.description,
                    match_score=score,
                    analysis_mode=analysis_mode,
                    selection_reason=selection_reason,
                    matched_skills_json=_safe_json(matched_skills[:12]),
                    missing_skills_json=_safe_json(missing_skills[:12]),
                    status="pending",
                    application_id=app_row.id,
                )
                db.add(queue_item)
                stats.queued += 1
                db.commit()
                log_event(
                    db,
                    run_id=run.id,
                    level="info",
                    event="queued",
                    message=f"Queued for review: {listing.title} at {listing.company} ({score}/100).",
                    job_key=listing.dedupe_key,
                    user_id=effective_user_id,
                )

        run.status = interrupted[0] if interrupted else "completed"
        run.discovered = stats.discovered
        run.evaluated = stats.evaluated
        run.queued = stats.queued
        run.submitted = stats.submitted
        run.failed = stats.failed
        run.message = interrupted[1] if interrupted else f"Discovery/evaluation run completed for '{effective_query}'."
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


def approve_queue_item(
    db: Session,
    *,
    user_id: int,
    item_id: int,
    target_status: str = "interested",
    notes: str = "",
) -> AutomationQueueItem | None:
    item = (
        db.query(AutomationQueueItem)
        .filter(AutomationQueueItem.id == item_id, AutomationQueueItem.user_id == user_id)
        .first()
    )
    if not item:
        return None

    app: Application | None = None
    if item.application_id:
        app = (
            db.query(Application)
            .filter(Application.id == item.application_id, Application.user_id == user_id)
            .first()
        )
    if not app and item.url:
        norm_u = normalize_url(item.url) or item.url
        for cand in db.query(Application).filter(Application.user_id == user_id).all():
            cand_u = normalize_url(cand.url) if cand.url else ""
            if cand_u and cand_u == norm_u:
                app = cand
                break

    approval_note = (notes or "").strip()
    if app:
        if app.status in {"queued", "manual_review", "saved"} or target_status == "applied":
            app.status = target_status
        if target_status == "applied" and not (app.applied_date or "").strip():
            app.applied_date = datetime.now(timezone.utc).date().isoformat()
        app.origin = app.origin or "automation"
        if approval_note:
            app.notes = f"{app.notes}\n\n{approval_note}".strip() if (app.notes or "").strip() else approval_note
        db.add(app)
        db.flush()
    else:
        combined_note = f"Queued by automation. {item.selection_reason}".strip()
        if approval_note:
            combined_note = f"{combined_note}\n\n{approval_note}"
        app = Application(
            user_id=user_id,
            job_id=item.external_id,
            source=item.source,
            origin="automation",
            title=item.title,
            company=item.company,
            location=item.location,
            url=item.url,
            status=target_status,
            notes=combined_note,
            job_description=item.description,
            match_score=item.match_score,
            applied_date=datetime.now(timezone.utc).date().isoformat() if target_status == "applied" else "",
        )
        db.add(app)
        db.flush()

    item.status = "approved"
    item.application_id = app.id
    db.add(item)
    db.commit()
    db.refresh(item)
    log_event(
        db,
        run_id=item.run_id,
        level="info",
        event="queue_approved",
        message=f"Approved {item.title} at {item.company} -> tracker ({app.status}).",
        job_key=item.url or item.title,
        user_id=user_id,
    )
    return item


def dismiss_queue_item(
    db: Session,
    *,
    user_id: int,
    item_id: int,
) -> AutomationQueueItem | None:
    item = (
        db.query(AutomationQueueItem)
        .filter(AutomationQueueItem.id == item_id, AutomationQueueItem.user_id == user_id)
        .first()
    )
    if not item:
        return None

    item.status = "dismissed"
    db.add(item)

    if item.application_id:
        app = (
            db.query(Application)
            .filter(
                Application.id == item.application_id,
                Application.user_id == user_id,
                Application.origin == "automation",
                Application.status.in_(["queued", "manual_review"]),
            )
            .first()
        )
        if app:
            db.delete(app)

    db.commit()
    db.refresh(item)
    log_event(
        db,
        run_id=item.run_id,
        level="info",
        event="queue_dismissed",
        message=f"Dismissed {item.title} at {item.company} from review queue.",
        job_key=item.url or item.title,
        user_id=user_id,
    )
    return item


def _serialize_queue_item(item: AutomationQueueItem) -> dict:
    return {
        "id": item.id,
        "run_id": item.run_id,
        "external_id": item.external_id,
        "source": item.source,
        "title": item.title,
        "company": item.company,
        "location": item.location,
        "url": item.url,
        "description": item.description,
        "match_score": item.match_score,
        "analysis_mode": item.analysis_mode or "rule_based",
        "selection_reason": item.selection_reason,
        "matched_skills": _load_json_list(item.matched_skills_json),
        "missing_skills": _load_json_list(item.missing_skills_json),
        "status": item.status,
        "application_id": item.application_id,
        "created_at": item.created_at,
        "updated_at": item.updated_at,
    }


def build_status(db: Session, user_id: int | None = None) -> dict:
    settings = get_or_create_settings(db, user_id=user_id)
    effective_user_id = user_id if user_id is not None else settings.user_id

    run_query = db.query(AutomationRun)
    app_query = db.query(Application)
    log_query = db.query(AutomationLog)
    queue_query = db.query(AutomationQueueItem)
    if effective_user_id is not None:
        run_query = run_query.filter(AutomationRun.user_id == effective_user_id)
        app_query = app_query.filter(Application.user_id == effective_user_id)
        log_query = log_query.filter(AutomationLog.user_id == effective_user_id)
        queue_query = queue_query.filter(AutomationQueueItem.user_id == effective_user_id)

    recent_runs = run_query.order_by(AutomationRun.id.desc()).limit(10).all()
    last_run = recent_runs[0] if recent_runs else None

    pending_items = (
        queue_query.filter(AutomationQueueItem.status == "pending")
        .order_by(AutomationQueueItem.match_score.desc(), AutomationQueueItem.id.desc())
        .limit(30)
        .all()
    )
    pending_review_count = queue_query.filter(AutomationQueueItem.status == "pending").count()
    recent_cutoff = utcnow() - timedelta(hours=24)
    new_opportunities_count = (
        queue_query.filter(
            AutomationQueueItem.status == "pending",
            AutomationQueueItem.created_at >= recent_cutoff,
        ).count()
    )

    counts = {
        "saved": app_query.filter(Application.status == "saved").count(),
        "interested": app_query.filter(Application.status == "interested").count(),
        "queued": app_query.filter(Application.status == "queued").count(),
        "manual_review": app_query.filter(Application.status == "manual_review").count(),
        "applied": app_query.filter(Application.status == "applied").count(),
        "failed": app_query.filter(Application.status == "failed").count(),
        "pending_review": pending_review_count,
    }
    recent_logs = log_query.order_by(AutomationLog.id.desc()).limit(25).all()
    worker_note = (
        "Discovery & evaluation automation finds and scores opportunities against your profile. "
        "Nothing is submitted automatically—human review is required in the queue to approve and add roles to your tracker."
    )
    return {
        "settings": settings,
        "last_run": last_run,
        "recent_runs": recent_runs,
        "counts": counts,
        "queue_size": pending_review_count,
        "pending_review_count": pending_review_count,
        "new_opportunities_count": new_opportunities_count,
        "review_queue": [_serialize_queue_item(item) for item in pending_items],
        "recent_logs": recent_logs,
        "worker_note": worker_note,
    }
