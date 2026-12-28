import io
import json
from difflib import SequenceMatcher

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import Response
from sqlalchemy.orm import Session

from ..auth import require_authenticated_user
from ..db import get_db
from ..models.db_models import Profile, ProfileExtra, ResumeVersion, User
from ..models.schemas import (
    ResumeAssistRequest,
    ResumeAssistResponse,
    ResumeCompareResponse,
    ResumeDownloadRequest,
    ResumeExtractResponse,
    ResumePreviewResponse,
    ResumePreviewSection,
    ResumeStructured,
    ResumeVersionCreate,
    ResumeVersionOut,
)
from ..services.ai_service import AIServiceError
from ..services.docx_service import build_resume_docx
from ..services.pdf_service import build_resume_pdf
from ..services.resume_service import (
    ScannedPDFError,
    assist_resume,
    compare_resume_texts,
    extract_structured_profile,
    extract_text_from_docx,
    extract_text_from_pdf,
    prioritize_verified_profile_sections,
)
from ..services.automation_service import get_or_create_profile

router = APIRouter()
MAX_RESUME_UPLOAD_BYTES = 5 * 1024 * 1024


def _get_or_create_extra(db: Session, profile_id: int) -> ProfileExtra:
    extra = db.query(ProfileExtra).filter(ProfileExtra.profile_id == profile_id).order_by(ProfileExtra.id.asc()).first()
    if not extra:
        extra = ProfileExtra(profile_id=profile_id)
        db.add(extra)
        db.commit()
        db.refresh(extra)
    return extra


def _version_to_out(v: ResumeVersion) -> ResumeVersionOut:
    try:
        structured = json.loads(v.structured_json or "{}")
        if not isinstance(structured, dict):
            structured = {}
    except Exception:
        structured = {}
    # Extract the four metadata fields with defaults for backward compatibility
    keywords_to_add = structured.get("keywords_to_add", []) if isinstance(structured, dict) else []
    formatting_tips = structured.get("formatting_tips", []) if isinstance(structured, dict) else []
    model_used = structured.get("model_used", "") if isinstance(structured, dict) else ""
    caution = structured.get("caution", "") if isinstance(structured, dict) else ""
    try:
        bullets = json.loads(v.suggested_bullets_json or "[]")
        if not isinstance(bullets, list):
            bullets = []
    except Exception:
        bullets = []
    return ResumeVersionOut(
        id=v.id,
        profile_id=v.profile_id,
        kind=v.kind,
        label=v.label,
        source_filename=v.source_filename or "",
        target_role=v.target_role,
        job_description=v.job_description,
        resume_text=v.resume_text,
        structured=structured,
        tailored_summary=v.tailored_summary or "",
        suggested_bullets=[str(b) for b in bullets if str(b).strip()],
        created_at=v.created_at,
        keywords_to_add=keywords_to_add,
        formatting_tips=formatting_tips,
        model_used=model_used,
        caution=caution,
    )


@router.post("/resume/assist", response_model=ResumeAssistResponse)
async def resume_assist(payload: ResumeAssistRequest) -> ResumeAssistResponse:
    try:
        return await assist_resume(payload)
    except AIServiceError as e:
        raise HTTPException(status_code=503, detail=str(e)) from e


@router.post("/resume/extract", response_model=ResumeExtractResponse)
async def resume_extract(file: UploadFile = File(...)) -> ResumeExtractResponse:
    filename = (file.filename or "").lower()
    data = await file.read(MAX_RESUME_UPLOAD_BYTES + 1)
    if not data:
        raise HTTPException(status_code=400, detail="Empty file")
    if len(data) > MAX_RESUME_UPLOAD_BYTES:
        raise HTTPException(status_code=400, detail="File too large (max 5MB)")

    if filename.endswith(".pdf") or file.content_type == "application/pdf":
        try:
            text = extract_text_from_pdf(data)
        except ScannedPDFError as e:
            raise HTTPException(status_code=400, detail=str(e)) from e
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"Could not parse PDF: {type(e).__name__}") from e
    elif filename.endswith(".docx") or (file.content_type in {
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/octet-stream",
    } and filename.endswith(".docx")):
        try:
            text = extract_text_from_docx(data)
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e)) from e
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"Could not parse DOCX: {type(e).__name__}") from e
    elif filename.endswith(".txt") or (file.content_type or "").startswith("text/"):
        if b"\x00" in data:
            raise HTTPException(status_code=400, detail="Unsupported binary content in text file. Upload a valid UTF-8 TXT, PDF, or DOCX file.")
        try:
            text = data.decode("utf-8", errors="ignore")
        except Exception:
            text = data.decode("latin-1", errors="ignore")
    else:
        raise HTTPException(status_code=400, detail="Unsupported file type. Upload a PDF, DOCX, or TXT file.")

    text = text.strip()
    if not text:
        raise HTTPException(status_code=400, detail="No text could be extracted from the file")
    structured = extract_structured_profile(text)
    return ResumeExtractResponse(
        filename=file.filename or "resume",
        characters=len(text),
        text=text[:20000],
        structured=structured,
        extraction_method="heuristic",
        content_type=file.content_type or "",
    )


@router.post("/resume/versions", response_model=ResumeVersionOut)
def create_resume_version(
    payload: ResumeVersionCreate,
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
) -> ResumeVersionOut:
    profile = get_or_create_profile(db, user_id=current_user.id)
    # Build structured dict with the four metadata fields for backward compatibility
    structured = {
        "keywords_to_add": payload.keywords_to_add or [],
        "formatting_tips": payload.formatting_tips or [],
        "model_used": payload.model_used or "",
        "caution": payload.caution or "",
    }
    # Also include any existing structured data from payload if present
    if payload.structured:
        existing = payload.structured if isinstance(payload.structured, dict) else {}
        structured.update(existing)
    v = ResumeVersion(
        user_id=current_user.id,
        profile_id=profile.id,
        kind=(payload.kind or "uploaded")[:50],
        label=(payload.label or payload.kind or "Resume version")[:300],
        source_filename=(payload.source_filename or "")[:300],
        target_role=(payload.target_role or "")[:200],
        job_description=payload.job_description or "",
        resume_text=payload.resume_text or "",
        structured_json=json.dumps(structured, ensure_ascii=False),
        tailored_summary=payload.tailored_summary or "",
        suggested_bullets_json=json.dumps(payload.suggested_bullets or [], ensure_ascii=False),
    )
    db.add(v)
    db.commit()
    db.refresh(v)
    return _version_to_out(v)


@router.get("/resume/versions", response_model=list[ResumeVersionOut])
def list_resume_versions(
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
) -> list[ResumeVersionOut]:
    profile = get_or_create_profile(db, user_id=current_user.id)
    rows = (
        db.query(ResumeVersion)
        .filter(ResumeVersion.user_id == current_user.id, ResumeVersion.profile_id == profile.id)
        .order_by(ResumeVersion.id.desc())
        .limit(50)
        .all()
    )
    return [_version_to_out(v) for v in rows]


@router.get("/resume/versions/compare", response_model=ResumeCompareResponse)
def compare_resume_versions(
    left_id: int,
    right_id: int,
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
) -> ResumeCompareResponse:
    profile = get_or_create_profile(db, user_id=current_user.id)
    left = (
        db.query(ResumeVersion)
        .filter(ResumeVersion.id == left_id, ResumeVersion.user_id == current_user.id, ResumeVersion.profile_id == profile.id)
        .first()
    )
    right = (
        db.query(ResumeVersion)
        .filter(ResumeVersion.id == right_id, ResumeVersion.user_id == current_user.id, ResumeVersion.profile_id == profile.id)
        .first()
    )
    if not left or not right:
        raise HTTPException(status_code=404, detail="Resume version not found")
    text_diff = compare_resume_texts(left.resume_text, right.resume_text)
    try:
        left_b = [str(x) for x in json.loads(left.suggested_bullets_json or "[]")]
    except Exception:
        left_b = []
    try:
        right_b = [str(x) for x in json.loads(right.suggested_bullets_json or "[]")]
    except Exception:
        right_b = []
    left_set, right_set = set(left_b), set(right_b)
    try:
        left_struct = json.loads(left.structured_json or "{}")
    except Exception:
        left_struct = {}
    try:
        right_struct = json.loads(right.structured_json or "{}")
    except Exception:
        right_struct = {}
    left_skills = [str(s).strip() for s in (left_struct.get("skills") or []) if str(s).strip()] if isinstance(left_struct, dict) else []
    right_skills = [str(s).strip() for s in (right_struct.get("skills") or []) if str(s).strip()] if isinstance(right_struct, dict) else []
    left_skill_keys = {s.lower() for s in left_skills}
    right_skill_keys = {s.lower() for s in right_skills}
    return ResumeCompareResponse(
        left_id=left.id,
        right_id=right.id,
        left_label=left.label or f"Version {left.id}",
        right_label=right.label or f"Version {right.id}",
        summary_changed=(left.tailored_summary or "").strip() != (right.tailored_summary or "").strip(),
        skills_added=[s for s in right_skills if s.lower() not in left_skill_keys][:40],
        skills_removed=[s for s in left_skills if s.lower() not in right_skill_keys][:40],
        added_bullets=[b for b in right_b if b not in left_set][:40],
        removed_bullets=[b for b in left_b if b not in right_set][:40],
        added_lines=text_diff["added_lines"],
        removed_lines=text_diff["removed_lines"],
    )


@router.get("/resume/versions/{version_id}", response_model=ResumeVersionOut)
def get_resume_version(
    version_id: int,
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
) -> ResumeVersionOut:
    profile = get_or_create_profile(db, user_id=current_user.id)
    v = (
        db.query(ResumeVersion)
        .filter(ResumeVersion.id == version_id, ResumeVersion.user_id == current_user.id, ResumeVersion.profile_id == profile.id)
        .first()
    )
    if not v:
        raise HTTPException(status_code=404, detail="Resume version not found")
    return _version_to_out(v)


def _profile_for_download(db: Session, user_id: int) -> tuple[Profile, ProfileExtra]:
    profile = get_or_create_profile(db, user_id=user_id)
    extra = _get_or_create_extra(db, profile.id)
    return profile, extra


def _verified_resume_sections(profile: Profile, extra: ProfileExtra, payload: ResumeDownloadRequest) -> list[tuple[str, str]]:
    source_sections = [
        ("Candidate-provided Resume Text", profile.resume_text or ""),
        ("Experience", extra.experience or ""),
        ("Projects", extra.projects or ""),
        ("Skills", profile.skills or ""),
        ("Education", profile.education or ""),
        ("Certifications", extra.certifications or ""),
        ("Links", extra.links or ""),
    ]
    if not any(content.strip() for _, content in source_sections) and not any(
        (profile.name, profile.email, profile.location, extra.phone)
    ):
        raise HTTPException(
            status_code=400,
            detail="Save candidate details in your profile before downloading a resume.",
        )
    return prioritize_verified_profile_sections(
        source_sections,
        f"{payload.target_role}\n{payload.job_description}",
    )


@router.post("/resume/preview", response_model=ResumePreviewResponse)
def resume_preview(
    payload: ResumeDownloadRequest,
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
) -> ResumePreviewResponse:
    profile, extra = _profile_for_download(db, current_user.id)
    sections = _verified_resume_sections(profile, extra, payload)
    return ResumePreviewResponse(
        name=profile.name or "Candidate",
        email=profile.email or "",
        phone=extra.phone or "",
        location=profile.location or "",
        target_role=payload.target_role or "",
        sections=[ResumePreviewSection(title=title, content=content) for title, content in sections],
    )


@router.post('/resume/tailored-pdf')
def resume_tailored_pdf(
    payload: ResumeDownloadRequest,
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
):
    profile, _extra = _profile_for_download(db, current_user.id)
    sections = _verified_resume_sections(profile, _extra, payload)
    pdf = build_resume_pdf(
        name=profile.name or 'Candidate',
        email=profile.email,
        phone=_extra.phone,
        location=profile.location,
        sections=sections,
        target_role=payload.target_role,
    )
    return Response(content=pdf, media_type='application/pdf', headers={'Content-Disposition': 'attachment; filename="profile_resume.pdf"'})


@router.post('/resume/tailored-docx')
def resume_tailored_docx(
    payload: ResumeDownloadRequest,
    current_user: User = Depends(require_authenticated_user),
    db: Session = Depends(get_db),
):
    profile, _extra = _profile_for_download(db, current_user.id)
    sections = _verified_resume_sections(profile, _extra, payload)
    docx = build_resume_docx(
        name=profile.name or 'Candidate',
        email=profile.email,
        phone=_extra.phone,
        location=profile.location,
        sections=sections,
        target_role=payload.target_role,
    )
    return Response(content=docx, media_type='application/vnd.openxmlformats-officedocument.wordprocessingml.document', headers={'Content-Disposition': 'attachment; filename="profile_resume.docx"'})
