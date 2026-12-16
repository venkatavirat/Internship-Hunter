import json
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from ..db import get_db
from ..models.db_models import SavedSearch, utcnow
from ..models.schemas import JobOut, JobSearchResponse, SavedSearchIn, SavedSearchOut
from ..services.job_service import discover_and_store_jobs, get_job, query_jobs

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
    q: str = Query(default="intern", min_length=1, max_length=100),
    limit: int = Query(default=20, ge=1, le=50),
    page: int = Query(default=1, ge=1, le=100),
    source: str = Query(default="", max_length=100),
    location: str = Query(default="", max_length=100),
    country: str = Query(default="", max_length=100),
    work_mode: str = Query(default="", max_length=20),
    category: str = Query(default="", max_length=50),
    sort: str = Query(default="recent", max_length=20),
    include_expired: bool = Query(default=False),
    discover: bool = Query(default=True),
    db: Session = Depends(get_db),
) -> JobSearchResponse:
    warnings: list[str] = []
    offset = (page - 1) * limit
    if discover:
        # Fetch from external sources and persist (safe to rerun; deduped).
        _created, warnings = await discover_and_store_jobs(db, query=q, limit=limit)
    results, total = query_jobs(
        db, q=q, limit=limit, offset=offset, source=source, location=location,
        country=country, work_mode=work_mode, category=category, sort=sort, include_expired=include_expired,
    )
    return JobSearchResponse(
        query=q, count=len(results), total=total, page=page, page_size=limit, results=results, warnings=warnings,
        filters_applied={"source": source, "location": location, "country": country, "work_mode": work_mode, "category": category, "sort": sort, "include_expired": include_expired, "discover": discover},
    )


@router.get("/jobs/{job_id}", response_model=JobOut)
def job_detail(job_id: int, db: Session = Depends(get_db)) -> JobOut:
    job = get_job(db, job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    return job


@router.get("/saved-searches", response_model=list[SavedSearchOut])
def list_saved_searches(db: Session = Depends(get_db)) -> list[SavedSearchOut]:
    rows = db.query(SavedSearch).order_by(SavedSearch.updated_at.desc(), SavedSearch.id.desc()).all()
    return [_to_saved_out(r) for r in rows]


@router.post("/saved-searches", response_model=SavedSearchOut)
def create_saved_search(payload: SavedSearchIn, db: Session = Depends(get_db)) -> SavedSearchOut:
    row = SavedSearch(
        name=(payload.name or payload.query or "Saved search")[:200],
        query=(payload.query or "intern")[:200],
        filters_json=json.dumps(payload.filters or {}, ensure_ascii=False),
    )
    db.add(row); db.commit(); db.refresh(row)
    return _to_saved_out(row)


@router.put("/saved-searches/{search_id}", response_model=SavedSearchOut)
def update_saved_search(search_id: int, payload: SavedSearchIn, db: Session = Depends(get_db)) -> SavedSearchOut:
    row = db.get(SavedSearch, search_id)
    if not row:
        raise HTTPException(status_code=404, detail="Saved search not found")
    row.name = (payload.name or row.name)[:200]
    row.query = (payload.query or row.query)[:200]
    row.filters_json = json.dumps(payload.filters or {}, ensure_ascii=False)
    row.updated_at = utcnow()
    db.add(row); db.commit(); db.refresh(row)
    return _to_saved_out(row)


@router.delete("/saved-searches/{search_id}")
def delete_saved_search(search_id: int, db: Session = Depends(get_db)) -> dict:
    row = db.get(SavedSearch, search_id)
    if not row:
        raise HTTPException(status_code=404, detail="Saved search not found")
    db.delete(row); db.commit()
    return {"ok": True}
