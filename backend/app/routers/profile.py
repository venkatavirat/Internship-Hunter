from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from ..auth import require_authenticated_user
from ..db import get_db
from ..models.db_models import Profile, ProfileExtra, User
from ..models.schemas import ProfileIn, ProfileOut

router = APIRouter()


def _get_or_create_profile(db: Session, user_id: int) -> Profile:
    profile = db.query(Profile).filter(Profile.user_id == user_id).order_by(Profile.id.asc()).first()
    if not profile:
        profile = Profile(user_id=user_id)
        db.add(profile)
        db.commit()
        db.refresh(profile)
    return profile


def _get_or_create_extra(db: Session, profile_id: int) -> ProfileExtra:
    extra = db.query(ProfileExtra).filter(ProfileExtra.profile_id == profile_id).order_by(ProfileExtra.id.asc()).first()
    if not extra:
        extra = ProfileExtra(profile_id=profile_id)
        db.add(extra)
        db.commit()
        db.refresh(extra)
    return extra


def _combined(profile: Profile, extra: ProfileExtra) -> dict:
    return {
        "id": profile.id,
        "name": profile.name or "",
        "email": profile.email or "",
        "location": profile.location or "",
        "education": profile.education or "",
        "skills": profile.skills or "",
        "interests": profile.interests or "",
        "resume_text": profile.resume_text or "",
        "phone": extra.phone or "",
        "links": extra.links or "",
        "projects": extra.projects or "",
        "experience": extra.experience or "",
        "certifications": extra.certifications or "",
        "updated_at": profile.updated_at,
    }


@router.get("/profile", response_model=ProfileOut)
def get_profile(current_user: User = Depends(require_authenticated_user), db: Session = Depends(get_db)) -> ProfileOut:
    profile = _get_or_create_profile(db, current_user.id)
    extra = _get_or_create_extra(db, profile.id)
    return ProfileOut(**_combined(profile, extra))


@router.put("/profile", response_model=ProfileOut)
def update_profile(payload: ProfileIn, current_user: User = Depends(require_authenticated_user), db: Session = Depends(get_db)) -> ProfileOut:
    profile = _get_or_create_profile(db, current_user.id)
    extra = _get_or_create_extra(db, profile.id)
    data = payload.model_dump()
    for field in ("name", "email", "location", "education", "skills", "interests", "resume_text"):
        setattr(profile, field, data.get(field, ""))
    for field in ("phone", "links", "projects", "experience", "certifications"):
        setattr(extra, field, data.get(field, ""))
    db.add(profile)
    db.add(extra)
    db.commit()
    db.refresh(profile)
    db.refresh(extra)
    return ProfileOut(**_combined(profile, extra))
