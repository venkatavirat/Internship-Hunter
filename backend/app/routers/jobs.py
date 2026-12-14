from fastapi import APIRouter, Query

from ..models.schemas import JobSearchResponse
from ..services.job_service import search_jobs

router = APIRouter()


@router.get("/jobs/search", response_model=JobSearchResponse)
async def jobs_search(
    q: str = Query(default="intern", min_length=1, max_length=100),
    limit: int = Query(default=20, ge=1, le=50),
) -> JobSearchResponse:
    results = await search_jobs(q, limit=limit)
    return JobSearchResponse(query=q, count=len(results), results=results)
