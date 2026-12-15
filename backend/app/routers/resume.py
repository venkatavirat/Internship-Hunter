from fastapi import APIRouter, Depends, File, Header, HTTPException, UploadFile
from fastapi.responses import Response
from fastapi.security import HTTPBasicCredentials
from sqlalchemy.orm import Session

from ..auth import auth_or_automation_secret, security
from ..db import get_db
from ..models.schemas import ResumeAssistRequest, ResumeAssistResponse
from ..services.ai_service import AIServiceError
from ..services.pdf_service import build_resume_pdf
from ..services.resume_service import assist_resume, extract_text_from_pdf
from ..services.automation_service import get_or_create_profile

router = APIRouter()


def _require_access(
    x_automation_secret: str | None = Header(default=None),
    credentials: HTTPBasicCredentials | None = Depends(security),
):
    auth_or_automation_secret(x_automation_secret, credentials)


@router.post("/resume/assist", response_model=ResumeAssistResponse)
async def resume_assist(payload: ResumeAssistRequest) -> ResumeAssistResponse:
    try:
        return await assist_resume(payload)
    except AIServiceError as e:
        raise HTTPException(status_code=503, detail=str(e)) from e


@router.post("/resume/extract")
async def resume_extract(file: UploadFile = File(...)) -> dict:
    filename = (file.filename or "").lower()
    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="Empty file")
    if len(data) > 5 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="File too large (max 5MB)")

    if filename.endswith(".pdf") or file.content_type == "application/pdf":
        try:
            text = extract_text_from_pdf(data)
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"Could not parse PDF: {type(e).__name__}") from e
    elif filename.endswith(".txt") or (file.content_type or "").startswith("text/"):
        try:
            text = data.decode("utf-8", errors="ignore")
        except Exception:
            text = data.decode("latin-1", errors="ignore")
    else:
        raise HTTPException(status_code=400, detail="Unsupported file type. Upload a PDF or TXT file.")

    text = text.strip()
    if not text:
        raise HTTPException(status_code=400, detail="No text could be extracted from the file")
    return {"filename": file.filename, "characters": len(text), "text": text[:20000]}


@router.post('/resume/tailored-pdf', dependencies=[Depends(_require_access)])
async def resume_tailored_pdf(payload: ResumeAssistRequest, db: Session = Depends(get_db)):
    try:
        result = await assist_resume(payload)
    except AIServiceError as e:
        raise HTTPException(status_code=503, detail=str(e)) from e
    profile = get_or_create_profile(db)
    pdf = build_resume_pdf(
        name=profile.name or 'Candidate',
        email=profile.email,
        location=profile.location,
        education=profile.education,
        skills=profile.skills,
        summary=result.tailored_summary,
        bullets=result.suggested_bullets,
        target_role=payload.target_role,
    )
    return Response(content=pdf, media_type='application/pdf', headers={'Content-Disposition': 'attachment; filename="tailored_resume.pdf"'})
