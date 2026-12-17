import json
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func
from sqlalchemy.orm import Session

from ..auth import require_authenticated_user
from ..db import get_db
from ..models.db_models import JobListing, SavedSearch, User, utcnow
from ..models.schemas import (
    JobMatchBatchRequest,
    JobMatchBatchResponse,
    JobMatchRequest,
    JobMatchResultOut,
    JobOut,
    JobSearchResponse,
    SavedSearchIn,
    SavedSearchOut,
)
from ..services.job_service import (
    discover_and_store_jobs_with_status,
    get_job,
    get_source_statuses,
    job_dedupe_key,
    query_jobs,
)
from ..services.match_service import match_job, match_jobs

router = APIRouter()


def _to_saved_out(row: SavedSearch) -> SavedSearchOut:
    try:
        filters = json.loads(row.filters_json or "{}")
        if not isinstance(filters, dict):
            filters = {}
    except Exception:
        filters = {}
    return SavedSearchOut(id=row.id, name=row.name, query=row.query, filters=filters, created_at=row.created_at, updated_at=row.updated_at)


@router.get("/jobs/search", response_model=JobSearchResponse)
async def jobs_search(
    q: str = Query(default="", max_length=100),
    limit: int = Query(default=20, ge=1, le=50),
    page: int = Query(default=1, ge=1, le=100),
    source: str = Query(default="", pattern="^(remotive|arbeitnow|jobicy)?$"),
    location: str = Query(default="", max_length=100),
    country: str = Query(default="", max_length=100),
    skills: str = Query(default="", max_length=500),
    work_mode: str = Query(default="", max_length=20),
    category: str = Query(default="", max_length=100),
    sort: str = Query(default="relevance", pattern="^(relevance|recent|company|title)$"),
    include_expired: bool = Query(default=False),
    discover: bool = Query(default=True),
    db: Session = Depends(get_db),
) -> JobSearchResponse:
    warnings: list[str] = []
    fresh_keys: set[str] = set()
    if discover:
        _, warnings, source_statuses, fresh_keys = await discover_and_store_jobs_with_status(
            db,
            query=q,
            limit=limit,
            location=location,
            country=country,
            source=source,
        )
    else:
        source_statuses = get_source_statuses(db, source)
    results, total = query_jobs(
        db,
        q=q,
        source=source,
        location=location,
        country=country,
        skills=skills,
        work_mode=work_mode,
        category=category,
        sort=sort,
        include_expired=include_expired,
        limit=limit,
        offset=(page - 1) * limit,
    )
    results = [
        row.model_copy(update={
            "freshness": (
                "expired"
                if row.is_expired
                else "freshly_fetched"
                if job_dedupe_key(row.source, row.title, row.company, row.url) in fresh_keys
                else "previously_stored"
            )
        })
        for row in results
    ]
    filters_applied = {
        "source": source,
        "location": location,
        "country": country,
        "skills": skills,
        "work_mode": work_mode,
        "category": category,
        "sort": sort,
        "include_expired": include_expired,
    }
    if discover and total == 0 and not warnings:
        warnings.append("No matching listings were found in the selected public sources or saved results.")
    return JobSearchResponse(
        query=q,
        count=len(results),
        results=results,
        warnings=warnings,
        total=total,
        page=page,
        limit=limit,
        page_size=limit,
        filters_applied=filters_applied,
        source_statuses=source_statuses,
    )


@router.get("/jobs/suggestions", response_model=list[str])
def jobs_suggestions(
    q: str = Query(min_length=1, max_length=80),
    limit: int = Query(default=8, ge=1, le=12),
    db: Session = Depends(get_db),
) -> list[str]:
    terms = [term for term in q.strip().lower().split() if term][:6]
    query = db.query(JobListing.title).filter(JobListing.is_expired.is_(False))
    for term in terms:
        query = query.filter(func.lower(JobListing.title).like(f"%{term}%"))
    matches = (
        query.group_by(JobListing.title)
        .order_by(func.max(JobListing.last_seen_at).desc(), JobListing.title.asc())
        .limit(limit)
        .all()
    )
    return [title for (title,) in matches if title]


@router.get("/jobs/{job_id}", response_model=JobOut)
def jobs_get(job_id: int, db: Session = Depends(get_db)) -> JobOut:
    row = get_job(db, job_id)
    if not row:
        raise HTTPException(status_code=404, detail="Job not found")
    return row


@router.post("/jobs/{job_id}/match", response_model=JobMatchResultOut)
async def jobs_match_one(job_id: int, payload: JobMatchRequest, current_user: User = Depends(require_authenticated_user), db: Session = Depends(get_db)) -> JobMatchResultOut:
    try:
        return await match_job(db, user_id=current_user.id, job_id=job_id, force_refresh=payload.force_refresh, use_ai=payload.use_ai)
    except ValueError:
        raise HTTPException(status_code=404, detail="Job not found")
    except RuntimeError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@router.get("/jobs/{job_id}/match", response_model=JobMatchResultOut)
async def jobs_match_get(job_id: int, force_refresh: bool = Query(default=False), use_ai: bool = Query(default=True), current_user: User = Depends(require_authenticated_user), db: Session = Depends(get_db)) -> JobMatchResultOut:
    try:
        return await match_job(db, user_id=current_user.id, job_id=job_id, force_refresh=force_refresh, use_ai=use_ai)
    except ValueError:
        raise HTTPException(status_code=404, detail="Job not found")
    except RuntimeError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@router.post("/jobs/match/batch", response_model=JobMatchBatchResponse)
async def jobs_match_batch(payload: JobMatchBatchRequest, current_user: User = Depends(require_authenticated_user), db: Session = Depends(get_db)) -> JobMatchBatchResponse:
    try:
        profile_fp, results, warnings = await match_jobs(db, user_id=current_user.id, job_ids=payload.job_ids, force_refresh=payload.force_refresh, use_ai=payload.use_ai)
        return JobMatchBatchResponse(profile_fingerprint=profile_fp, results=results, warnings=warnings)
    except RuntimeError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@router.get("/saved-searches", response_model=list[SavedSearchOut])
def saved_searches_list(current_user: User = Depends(require_authenticated_user), db: Session = Depends(get_db)) -> list[SavedSearchOut]:
    rows = db.query(SavedSearch).filter(SavedSearch.user_id == current_user.id).order_by(SavedSearch.updated_at.desc(), SavedSearch.id.desc()).all()
    return [_to_saved_out(r) for r in rows]


@router.post("/saved-searches", response_model=SavedSearchOut)
def saved_searches_create(payload: SavedSearchIn, current_user: User = Depends(require_authenticated_user), db: Session = Depends(get_db)) -> SavedSearchOut:
    row = SavedSearch(user_id=current_user.id, name=payload.name.strip(), query=payload.query.strip(), filters_json=json.dumps(payload.filters or {}))
    db.add(row)
    db.commit()
    db.refresh(row)
    return _to_saved_out(row)


@router.put("/saved-searches/{search_id}", response_model=SavedSearchOut)
def saved_searches_update(search_id: int, payload: SavedSearchIn, current_user: User = Depends(require_authenticated_user), db: Session = Depends(get_db)) -> SavedSearchOut:
    row = db.query(SavedSearch).filter(SavedSearch.id == search_id, SavedSearch.user_id == current_user.id).first()
    if not row:
        raise HTTPException(status_code=404, detail="Saved search not found")
    row.name = payload.name.strip()
    row.query = payload.query.strip()
    row.filters_json = json.dumps(payload.filters or {})
    row.updated_at = utcnow()
    db.add(row)
    db.commit()
    db.refresh(row)
    return _to_saved_out(row)


@router.delete("/saved-searches/{search_id}")
def saved_searches_delete(search_id: int, current_user: User = Depends(require_authenticated_user), db: Session = Depends(get_db)) -> dict:
    row = db.query(SavedSearch).filter(SavedSearch.id == search_id, SavedSearch.user_id == current_user.id).first()
    if not row:
        raise HTTPException(status_code=404, detail="Saved search not found")
    db.delete(row)
    db.commit()
    return {"ok": True}
