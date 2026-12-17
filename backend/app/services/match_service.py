import json
from typing import Any

from sqlalchemy import and_, or_
from sqlalchemy.orm import Session
from sqlalchemy.exc import IntegrityError

from ..models.db_models import Application, JobListing, MatchResult, Profile, ProfileExtra, utcnow
from ..models.schemas import JobMatchResultOut
from .matching_service import ALGORITHM_VERSION, compute_match, job_fingerprint, maybe_enhance_with_ai, profile_fingerprint


def _get_profile(db: Session, user_id: int | None = None) -> tuple[dict[str, Any], str]:
    query = db.query(Profile)
    if user_id is not None:
        query = query.filter(Profile.user_id == user_id)
    profile = query.order_by(Profile.id.asc()).first()
    extra = (
        db.query(ProfileExtra)
        .filter(ProfileExtra.profile_id == (profile.id if profile else -1))
        .order_by(ProfileExtra.id.asc())
        .first()
        if profile
        else None
    )
    data = {
        "name": (profile.name if profile else "") or "",
        "email": (profile.email if profile else "") or "",
        "location": (profile.location if profile else "") or "",
        "education": (profile.education if profile else "") or "",
        "skills": (profile.skills if profile else "") or "",
        "interests": (profile.interests if profile else "") or "",
        "resume_text": (profile.resume_text if profile else "") or "",
        "phone": (extra.phone if extra else "") or "",
        "links": (extra.links if extra else "") or "",
        "projects": (extra.projects if extra else "") or "",
        "experience": (extra.experience if extra else "") or "",
        "certifications": (extra.certifications if extra else "") or "",
    }
    return data, profile_fingerprint(data)


def _job_dict(job: JobListing) -> dict[str, Any]:
    return {
        "id": job.id,
        "title": job.title or "",
        "company": job.company or "",
        "location": job.location or "",
        "description": job.description or "",
        "tags": job.tags or "",
        "source": job.source or "",
        "url": job.url or "",
    }


def _load_cached(db: Session, *, user_id: int | None, job_id: int, profile_fp: str, job_fp: str) -> MatchResult | None:
    user_filter = MatchResult.user_id == user_id if user_id is not None else MatchResult.user_id.is_(None)
    rows = (
        db.query(MatchResult)
        .filter(
            user_filter,
            MatchResult.job_id == job_id,
            MatchResult.profile_fingerprint == profile_fp,
            MatchResult.job_fingerprint == job_fp,
        )
        .order_by(MatchResult.updated_at.desc(), MatchResult.id.desc())
        .all()
    )
    for row in rows:
        if row.algorithm_version == ALGORITHM_VERSION:
            return row
    return None


def _row_to_out(row: MatchResult, *, cached: bool) -> JobMatchResultOut:
    try:
        payload = json.loads(row.result_json or "{}")
    except json.JSONDecodeError as error:
        raise RuntimeError("Stored match result is invalid; force a refresh.") from error
    if not isinstance(payload, dict) or not {
        "overall_score",
        "match_category",
        "confidence",
        "score_breakdown",
    }.issubset(payload):
        raise RuntimeError("Stored match result is incomplete; force a refresh.")
    payload.setdefault("job_id", row.job_id)
    payload.setdefault("overall_score", row.overall_score)
    payload.setdefault("match_category", row.match_category)
    payload.setdefault("confidence", {"label": row.confidence_label or "low", "overall": row.confidence_overall or 0.0, "profile_completeness": 0.0, "job_completeness": 0.0, "insufficient_candidate_components": [], "insufficient_job_components": []})
    payload.setdefault("score_breakdown", [])
    payload["cached"] = cached
    payload["profile_fingerprint"] = row.profile_fingerprint
    payload["job_fingerprint"] = row.job_fingerprint
    payload["method"] = row.algorithm_version or ALGORITHM_VERSION
    payload["computed_at"] = row.updated_at
    payload["ai_used"] = bool(row.ai_used)
    payload["ai_status"] = row.ai_status or "not_requested"
    return JobMatchResultOut(**payload)


def _update_cache_row(row: MatchResult, result: dict[str, Any]) -> None:
    row.overall_score = int(result.get("overall_score", 0) or 0)
    row.match_category = str(result.get("match_category") or "poor_match")
    row.confidence_label = str(((result.get("confidence") or {}).get("label")) or "low")
    row.confidence_overall = float(((result.get("confidence") or {}).get("overall")) or 0.0)
    row.ai_used = bool(result.get("ai_used"))
    row.ai_status = str(result.get("ai_status") or "not_requested")
    row.algorithm_version = str(result.get("method") or ALGORITHM_VERSION)
    row.result_json = json.dumps(result, ensure_ascii=False, default=str)
    row.updated_at = utcnow()


def _sync_tracked_application_score(db: Session, *, user_id: int | None, job: JobListing, score: int) -> bool:
    identities = []
    if job.url:
        identities.append(Application.url == job.url)
    if job.external_id and job.source:
        identities.append(and_(Application.source == job.source, Application.job_id == job.external_id))
    if not identities:
        return False

    changed = False
    query = db.query(Application).filter(or_(*identities))
    if user_id is not None:
        query = query.filter(Application.user_id == user_id)
    tracked = query.all()
    for application in tracked:
        if application.match_score != score:
            application.match_score = score
            changed = True
    return changed


async def match_job(db: Session, *, user_id: int | None = None, job_id: int, force_refresh: bool = False, use_ai: bool = True) -> JobMatchResultOut:
    job_row = db.query(JobListing).filter(JobListing.id == job_id).first()
    if not job_row:
        raise ValueError("Job not found")
    profile, profile_fp = _get_profile(db, user_id)
    job = _job_dict(job_row)
    job_fp = job_fingerprint(job)

    if not force_refresh:
        cached = _load_cached(db, user_id=user_id, job_id=job_id, profile_fp=profile_fp, job_fp=job_fp)
        if cached:
            if use_ai and cached.ai_status == "skipped":
                try:
                    base_result = json.loads(cached.result_json or "{}")
                except json.JSONDecodeError as error:
                    raise RuntimeError("Stored match result is invalid; force a refresh.") from error
                if isinstance(base_result, dict) and "overall_score" in base_result:
                    result = await maybe_enhance_with_ai(base_result, profile=profile, job=job)
                    _update_cache_row(cached, result)
                    _sync_tracked_application_score(db, user_id=user_id, job=job_row, score=int(result.get("overall_score", 0) or 0))
                    db.add(cached)
                    db.commit()
                    db.refresh(cached)
                    return _row_to_out(cached, cached=False)
            if _sync_tracked_application_score(db, user_id=user_id, job=job_row, score=cached.overall_score):
                db.commit()
            return _row_to_out(cached, cached=True)

    base = compute_match(profile=profile, job=job)
    base["job_id"] = job_id
    if use_ai:
        result = await maybe_enhance_with_ai(base, profile=profile, job=job)
    else:
        result = dict(base)
        result["ai_used"] = False
        result["ai_status"] = "skipped"
        result["ai_note"] = "Deterministic score shown (AI explanation not requested)."

    row = _load_cached(db, user_id=user_id, job_id=job_id, profile_fp=profile_fp, job_fp=job_fp)
    if not row:
        row = MatchResult(
            user_id=user_id,
            job_id=job_id,
            profile_fingerprint=profile_fp,
            job_fingerprint=job_fp,
            algorithm_version=ALGORITHM_VERSION,
        )
        db.add(row)
    _update_cache_row(row, result)
    db.flush()
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        row = _load_cached(db, user_id=user_id, job_id=job_id, profile_fp=profile_fp, job_fp=job_fp)
        if row is None:
            raise
        _update_cache_row(row, result)
        db.add(row)
        db.commit()
    _sync_tracked_application_score(db, user_id=user_id, job=job_row, score=int(result.get("overall_score", 0) or 0))
    db.commit()
    db.refresh(row)
    return _row_to_out(row, cached=False)


async def match_jobs(db: Session, *, user_id: int | None = None, job_ids: list[int], force_refresh: bool = False, use_ai: bool = True) -> tuple[str, list[JobMatchResultOut], list[str]]:
    profile, profile_fp = _get_profile(db, user_id)
    warnings: list[str] = []
    if not any((profile.get(k) or "").strip() for k in ["skills", "resume_text", "projects", "experience", "education"]):
        warnings.append("Candidate profile is mostly empty. Add skills, education, projects, or resume text for meaningful match scores.")
    results: list[JobMatchResultOut] = []
    seen = set()
    for jid in job_ids:
        if jid in seen:
            continue
        seen.add(jid)
        try:
            results.append(await match_job(db, user_id=user_id, job_id=jid, force_refresh=force_refresh, use_ai=use_ai))
        except ValueError:
            warnings.append(f"Job {jid} was not found.")
        except Exception:
            warnings.append(f"Job {jid} could not be matched.")
    return profile_fp, results, warnings
