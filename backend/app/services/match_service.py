import json
import re
from typing import Any

from sqlalchemy import and_, or_
from sqlalchemy.orm import Session
from sqlalchemy.exc import IntegrityError

from ..models.db_models import Application, JobListing, MatchResult, Profile, ProfileExtra, utcnow
from ..models.schemas import JobMatchResultOut
from .matching_service import ALGORITHM_VERSION, compute_match, job_fingerprint, maybe_enhance_with_ai, profile_fingerprint


def _get_profile(db: Session) -> tuple[dict[str, Any], str]:
    profile = db.query(Profile).order_by(Profile.id.asc()).first()
    extra = db.query(ProfileExtra).filter(ProfileExtra.profile_id == (profile.id if profile else -1)).order_by(ProfileExtra.id.asc()).first() if profile else None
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


def _job_dict(row: JobListing) -> dict[str, Any]:
    def _loads(v: str):
        if not v:
            return []
        try:
            data = json.loads(v)
            return data if isinstance(data, list) else []
        except json.JSONDecodeError:
            return [item.strip() for item in re.split(r"[,;\n|]+", v) if item.strip()]
    return {
        "id": row.id,
        "source": row.source or "",
        "title": row.title or "",
        "company": row.company or "",
        "location": row.location or "",
        "country": row.country or "",
        "work_mode": row.work_mode or "unknown",
        "url": row.url or "",
        "application_url": row.application_url or row.url or "",
        "description": row.description or "",
        "tags": _loads(row.tags),
        "required_skills": _loads(row.required_skills),
        "category": row.category or "",
        "posted_at": str(row.posted_at or ""),
    }


def _load_cached(db: Session, *, job_id: int, profile_fp: str, job_fp: str) -> MatchResult | None:
    return (
        db.query(MatchResult)
        .filter(
            MatchResult.job_id == job_id,
            MatchResult.profile_fingerprint == profile_fp,
            MatchResult.job_fingerprint == job_fp,
            MatchResult.algorithm_version == ALGORITHM_VERSION,
        )
        .order_by(MatchResult.updated_at.desc(), MatchResult.id.desc())
        .first()
    )


def _to_out(row: MatchResult, *, cached: bool) -> JobMatchResultOut:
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
    payload["ai_status"] = row.ai_status or ("used" if row.ai_used else "not_requested")
    # ensure required keys
    for k, v in {"matching_skills": [], "missing_required_skills": [], "missing_preferred_skills": [], "relevant_projects": [], "relevant_experience": [], "eligibility_concerns": [], "evidence": [], "explanation": "", "method": ALGORITHM_VERSION, "weights": {}, "insufficient_data": {"candidate": [], "job": []}, "ai_provider": "", "ai_model": "", "ai_note": ""}.items():
        payload.setdefault(k, v)
    return JobMatchResultOut(**payload)


def _update_cache_row(row: MatchResult, result: dict[str, Any]) -> None:
    row.overall_score = int(result["overall_score"])
    row.match_category = str(result["match_category"])
    confidence = result.get("confidence") or {}
    row.confidence_label = str(confidence.get("label", ""))
    row.confidence_overall = float(confidence.get("overall", 0.0) or 0.0)
    row.algorithm_version = ALGORITHM_VERSION
    row.ai_used = bool(result.get("ai_used"))
    row.ai_status = str(result.get("ai_status") or ("used" if row.ai_used else "not_configured"))
    row.result_json = json.dumps(result, ensure_ascii=False, default=str)
    row.updated_at = utcnow()


def _sync_tracked_application_score(db: Session, job: JobListing, score: int) -> bool:
    identities = []
    if job.url:
        identities.append(Application.url == job.url)
    if job.external_id and job.source:
        identities.append(and_(Application.source == job.source, Application.job_id == job.external_id))
    if not identities:
        return False

    changed = False
    tracked = db.query(Application).filter(or_(*identities)).all()
    for application in tracked:
        if application.match_score != score:
            application.match_score = score
            changed = True
    return changed


async def match_job(db: Session, *, job_id: int, force_refresh: bool = False, use_ai: bool = True) -> JobMatchResultOut:
    job_row = db.query(JobListing).filter(JobListing.id == job_id).first()
    if not job_row:
        raise ValueError("Job not found")
    profile, profile_fp = _get_profile(db)
    job = _job_dict(job_row)
    job_fp = job_fingerprint(job)

    if not force_refresh:
        cached = _load_cached(db, job_id=job_id, profile_fp=profile_fp, job_fp=job_fp)
        if cached:
            if use_ai and cached.ai_status == "skipped":
                try:
                    base_result = json.loads(cached.result_json or "{}")
                except json.JSONDecodeError as error:
                    raise RuntimeError("Stored match result is invalid; force a refresh.") from error
                if isinstance(base_result, dict) and "overall_score" in base_result:
                    result = await maybe_enhance_with_ai(base_result, profile=profile, job=job)
                    cached.ai_used = bool(result.get("ai_used"))
                    cached.ai_status = str(result.get("ai_status") or "unavailable")
                    cached.result_json = json.dumps(result, ensure_ascii=False, default=str)
                    cached.updated_at = utcnow()
                    _sync_tracked_application_score(db, job_row, int(result["overall_score"]))
                    db.commit()
                    db.refresh(cached)
                    return _to_out(cached, cached=False)
            if _sync_tracked_application_score(db, job_row, cached.overall_score):
                db.commit()
            return _to_out(cached, cached=True)

    base = compute_match(profile, job)
    base["job_id"] = job_id
    result = base
    if use_ai:
        result = await maybe_enhance_with_ai(base, profile=profile, job=job)
    else:
        result = dict(base)
        result["ai_used"] = False
        result["ai_status"] = "skipped"
        result["ai_note"] = "Deterministic score shown (AI explanation not requested)."

    # persist
    row = _load_cached(db, job_id=job_id, profile_fp=profile_fp, job_fp=job_fp)
    if not row:
        row = MatchResult(
            job_id=job_id,
            profile_fingerprint=profile_fp,
            job_fingerprint=job_fp,
            algorithm_version=ALGORITHM_VERSION,
        )
        db.add(row)
    _update_cache_row(row, result)
    _sync_tracked_application_score(db, job_row, int(result["overall_score"]))
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        row = _load_cached(db, job_id=job_id, profile_fp=profile_fp, job_fp=job_fp)
        if row is None:
            raise
        _update_cache_row(row, result)
        _sync_tracked_application_score(db, job_row, int(result["overall_score"]))
        db.commit()
    db.refresh(row)
    return _to_out(row, cached=False)


async def match_jobs(db: Session, *, job_ids: list[int], force_refresh: bool = False, use_ai: bool = True) -> tuple[str, list[JobMatchResultOut], list[str]]:
    profile, profile_fp = _get_profile(db)
    warnings: list[str] = []
    # pre-check profile completeness
    if not any((profile.get(k) or "").strip() for k in ["skills", "resume_text", "projects", "experience", "education"]):
        warnings.append("Candidate profile is mostly empty. Add skills, education, projects, or resume text for meaningful match scores.")
    results: list[JobMatchResultOut] = []
    seen = set()
    for jid in job_ids:
        if jid in seen:
            continue
        seen.add(jid)
        try:
            results.append(await match_job(db, job_id=jid, force_refresh=force_refresh, use_ai=use_ai))
        except ValueError:
            warnings.append(f"Job {jid} was not found.")
    return profile_fp, results, warnings
