import io

import pdfplumber

from ..models.schemas import ResumeAssistRequest, ResumeAssistResponse
from .ai_service import chat_json


SYSTEM = """You are a resume assistant for internship applications.
Return ONLY a JSON object. No markdown.
Be truthful: never invent experience, degrees, metrics, employers, or technologies the candidate did not provide.
Only rephrase or emphasize existing content and suggest gaps as TODOs.
Schema:
{
  "tailored_summary": "string",
  "suggested_bullets": ["string"],
  "keywords_to_add": ["string"],
  "formatting_tips": ["string"]
}"""


def extract_text_from_pdf(data: bytes) -> str:
    if not data:
        return ""
    text_parts: list[str] = []
    with pdfplumber.open(io.BytesIO(data)) as pdf:
        for page in pdf.pages[:10]:
            page_text = page.extract_text() or ""
            if page_text.strip():
                text_parts.append(page_text)
    text = "\n".join(text_parts).strip()
    # basic cleanup
    lines = [line.strip() for line in text.splitlines()]
    return "\n".join(line for line in lines if line)


async def assist_resume(payload: ResumeAssistRequest) -> ResumeAssistResponse:
    user = f"""TARGET ROLE:
{payload.target_role or '(not specified)'}

JOB DESCRIPTION:
{payload.job_description}

CANDIDATE RESUME:
{payload.resume_text}

Produce tailored, truthful resume assistance. If the resume lacks evidence for a requirement, suggest how to frame existing related experience or mark it as a gap/TODO; do not fabricate."""
    raw, model_used = await chat_json(SYSTEM, user)
    return ResumeAssistResponse(
        tailored_summary=str(raw.get("tailored_summary") or ""),
        suggested_bullets=[str(x) for x in (raw.get("suggested_bullets") or []) if str(x).strip()],
        keywords_to_add=[str(x) for x in (raw.get("keywords_to_add") or []) if str(x).strip()],
        formatting_tips=[str(x) for x in (raw.get("formatting_tips") or []) if str(x).strip()],
        model_used=model_used,
    )
