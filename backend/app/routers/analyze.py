from fastapi import APIRouter, Depends, HTTPException

from ..auth import require_authenticated_user
from ..models.db_models import User
from ..models.schemas import AnalyzeRequest, AnalyzeResponse
from ..services.ai_service import AIServiceError
from ..services.analysis_service import analyze_job

router = APIRouter()


@router.post("/analyze", response_model=AnalyzeResponse)
async def analyze(payload: AnalyzeRequest, current_user: User = Depends(require_authenticated_user)) -> AnalyzeResponse:
    try:
        return await analyze_job(
            job_description=payload.job_description,
            resume_text=payload.resume_text,
            skills=payload.skills,
            interests=payload.interests,
        )
    except AIServiceError as e:
        # 503 makes it clear the upstream AI is unavailable/misconfigured.
        raise HTTPException(status_code=503, detail=str(e)) from e
