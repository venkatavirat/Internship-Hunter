from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from ..auth import require_authenticated_user
from ..db import get_db
from ..models.db_models import Profile, ProfileExtra, User
from ..models.schemas import AnalyzeRequest, AnalyzeResponse
from ..services.ai_service import AIServiceError
from ..services.analysis_service import analyze_job

router = APIRouter()


@router.post("/analyze", response_model=AnalyzeResponse)
async def analyze(
    payload: AnalyzeRequest,
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
) -> AnalyzeResponse:
    profile = db.query(Profile).filter(Profile.user_id == current_user.id).order_by(Profile.id.asc()).first()
    extra = (
        db.query(ProfileExtra).filter(ProfileExtra.profile_id == profile.id).order_by(ProfileExtra.id.asc()).first()
        if profile
        else None
    )

    resume_text = payload.resume_text or (profile.resume_text if profile else "") or ""
    skills = payload.skills or (profile.skills if profile else "") or ""
    interests = payload.interests or (profile.interests if profile else "") or ""
    extra_kwargs = {}
    if profile:
        extra_kwargs["education"] = profile.education or ""
        extra_kwargs["location"] = profile.location or ""
    if extra:
        extra_kwargs["projects"] = extra.projects or ""
        extra_kwargs["experience"] = extra.experience or ""
        extra_kwargs["certifications"] = extra.certifications or ""

    try:
        return await analyze_job(
            job_description=payload.job_description,
            resume_text=resume_text,
            skills=skills,
            interests=interests,
            **extra_kwargs,
        )
    except AIServiceError as e:
        # 503 makes it clear the upstream AI is unavailable/misconfigured when raised directly.
        raise HTTPException(status_code=503, detail=str(e)) from e
