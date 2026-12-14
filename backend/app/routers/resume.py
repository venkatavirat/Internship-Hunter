from fastapi import APIRouter, File, HTTPException, UploadFile

from ..models.schemas import ResumeAssistRequest, ResumeAssistResponse
from ..services.ai_service import AIServiceError
from ..services.resume_service import assist_resume, extract_text_from_pdf

router = APIRouter()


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
