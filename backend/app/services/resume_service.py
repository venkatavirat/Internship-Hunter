import io
import json
import re
import zipfile
from difflib import unified_diff
from typing import Any

try:
    from defusedxml import ElementTree as ET
except ImportError:  # pragma: no cover - defusedxml is in requirements.txt
    from xml.etree import ElementTree as ET

import pdfplumber

from ..config import get_settings
from ..models.schemas import AIUsageSummary, ResumeAssistRequest, ResumeAssistResponse, ResumeStructured
from .ai_errors import AIServiceError, AITransientError
from .ai_policy import SUPPORTED_PROVIDERS, provider_configured
from .ai_service import chat_json_with_meta
from .ai_utils import _redact
from .matching_service import ALGORITHM_VERSION, compute_match, extract_jd_details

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


def _validate_payload(raw: dict[str, Any]) -> None:
    summary = str(raw.get("tailored_summary") or "").strip()
    bullets = raw.get("suggested_bullets")
    if not summary and (not isinstance(bullets, list) or not bullets):
        raise AITransientError("AI response contained no usable resume suggestions")
    if "suggested_bullets" in raw and not isinstance(raw.get("suggested_bullets"), list):
        raise AITransientError("AI response has an invalid suggested_bullets field")
    if "keywords_to_add" in raw and not isinstance(raw.get("keywords_to_add"), list):
        raise AITransientError("AI response has an invalid keywords_to_add field")


class ScannedPDFError(ValueError):
    """Raised when a PDF contains pages/images but no extractable text layer."""


def extract_text_from_pdf(data: bytes) -> str:
    if not data:
        return ""
    text_parts: list[str] = []
    page_count = 0
    with pdfplumber.open(io.BytesIO(data)) as pdf:
        page_count = len(pdf.pages)
        for page in pdf.pages[:10]:
            page_text = page.extract_text() or ""
            if page_text.strip():
                text_parts.append(page_text)
    text = "\n".join(text_parts).strip()
    if not text and page_count > 0:
        raise ScannedPDFError(
            "No selectable text was found in this PDF (it appears to be a scanned or image-based PDF). "
            "Built-in OCR is unavailable; paste your resume text manually or upload a text-based PDF, DOCX, or TXT file."
        )
    # basic cleanup
    lines = [line.strip() for line in text.splitlines()]
    return "\n".join(line for line in lines if line)


def extract_text_from_docx(data: bytes) -> str:
    """Extract plain text from a DOCX (OOXML) file using stdlib only."""
    if not data:
        return ""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            info = zf.getinfo("word/document.xml")
            if info.file_size > MAX_DOCX_XML_BYTES:
                raise ValueError("DOCX document content is too large")
            with zf.open(info) as f:
                xml = f.read(MAX_DOCX_XML_BYTES + 1)
            if len(xml) > MAX_DOCX_XML_BYTES:
                raise ValueError("DOCX document content is too large")
    except ValueError:
        raise
    except Exception as e:
        raise ValueError(f"Invalid DOCX: {type(e).__name__}") from e
    try:
        root = ET.fromstring(xml)
    except Exception as e:
        raise ValueError(f"Invalid DOCX XML: {type(e).__name__}") from e
    ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
    parts: list[str] = []
    for para in root.findall(".//w:p", ns):
        texts = [t.text for t in para.findall(".//w:t", ns) if t.text]
        line = "".join(texts).strip()
        if line:
            parts.append(line)
    # Fallback: any text nodes
    if not parts:
        texts = [t.text.strip() for t in root.findall(".//w:t", ns) if t.text and t.text.strip()]
        parts = texts
    return "\n".join(parts).strip()

SECTION_HINTS = {
    "education": ["education", "academic", "academic background", "university", "college", "degree"],
    "skills": ["skills", "technical skills", "technologies", "stack", "core competencies", "tools"],
    "projects": ["projects", "project experience", "academic projects", "personal projects"],
    "experience": ["experience", "work experience", "employment", "internship", "internships", "work history", "relevant experience"],
    "certifications": ["certifications", "certificates", "licenses", "licenses & certifications", "courses"],
}

EMAIL_RE = re.compile(r"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b", re.I)
PHONE_RE = re.compile(r"(?:\+?\d[\d\s().-]{7,}\d)")
URL_RE = re.compile(r"https?://[^\s)]+|(?:www\.)[^\s)]+|(?:github\.com/[^\s)]+)|(?:linkedin\.com/[^\s)]+)", re.I)
MAX_DOCX_XML_BYTES = 10 * 1024 * 1024


def _lines(text: str) -> list[str]:
    return [re.sub(r"\s+", " ", line).strip(" \t-?*") for line in (text or "").replace("\r", "\n").split("\n")]


def _section_name(line: str) -> str | None:
    low = line.lower().strip().rstrip(":")
    for name, hints in SECTION_HINTS.items():
        if low == name or low in hints or any(low.startswith(h + ":") for h in hints):
            return name
    return None


def extract_structured_profile(text: str) -> ResumeStructured:
    # Deterministic, no-AI extraction. Returns only evidence found in text.
    raw_lines = _lines(text)
    non_empty = [l for l in raw_lines if l]
    warnings: list[str] = []
    if not non_empty:
        return ResumeStructured(warnings=["No text found to extract."])

    name = ""
    for line in non_empty[:5]:
        if EMAIL_RE.search(line) or PHONE_RE.search(line):
            continue
        if len(line) <= 60 and 1 <= len(line.split()) <= 6 and not any(ch.isdigit() for ch in line):
            name = line
            break
    if not name:
        name = non_empty[0][:80]
        warnings.append("Name was guessed from the first line; please verify.")

    emails = EMAIL_RE.findall(text or "")
    phones = [p.strip() for p in PHONE_RE.findall(text or "") if len(re.sub(r"\D", "", p)) >= 8]
    links = []
    seen_links = set()
    for m in URL_RE.findall(text or ""):
        link = m.rstrip(".,;")
        key = link.lower()
        if key not in seen_links:
            seen_links.add(key)
            links.append(link)

    sections: dict[str, list[str]] = {k: [] for k in SECTION_HINTS}
    current: str | None = None
    for line in raw_lines:
        if not line:
            continue
        sec = _section_name(line)
        if sec:
            current = sec
            continue
        if current:
            sections[current].append(line)

    # fallback skills extraction from a line containing commas
    if not sections["skills"]:
        for line in non_empty:
            low = line.lower()
            if low.startswith("skills") and ":" in line:
                parts = line.split(":", 1)[1]
                sections["skills"] = [p.strip() for p in re.split(r"[,|/?]", parts) if p.strip()]
                break
    else:
        parsed_skills: list[str] = []
        for entry in sections["skills"]:
            cleaned_entry = entry.split(":", 1)[1] if ":" in entry and len(entry.split(":", 1)[0]) <= 24 else entry
            parts = [p.strip() for p in re.split(r"[,|•·]+", cleaned_entry) if p.strip()]
            parsed_skills.extend(parts or [cleaned_entry.strip()])
        sections["skills"] = parsed_skills

    # de-dup while preserving order
    def uniq(items: list[str]) -> list[str]:
        out = []
        seen = set()
        for it in items:
            k = it.lower()
            if k and k not in seen:
                seen.add(k)
                out.append(it[:300])
        return out[:40]

    if not sections["education"]:
        warnings.append("No education section detected; please fill manually.")
    if not sections["skills"]:
        warnings.append("No skills section detected; please fill manually.")

    return ResumeStructured(
        name=name,
        email=emails[0] if emails else "",
        phone=phones[0] if phones else "",
        location="",
        education=uniq(sections["education"]),
        skills=uniq(sections["skills"]),
        projects=uniq(sections["projects"]),
        experience=uniq(sections["experience"]),
        certifications=uniq(sections["certifications"]),
        links=uniq(links),
        warnings=warnings,
    )


def compare_resume_texts(left: str, right: str) -> dict[str, list[str]]:
    left_lines = [l for l in _lines(left) if l]
    right_lines = [l for l in _lines(right) if l]
    diff = list(unified_diff(left_lines, right_lines, lineterm=""))
    added = [l[1:].strip() for l in diff if l.startswith("+") and not l.startswith("+++")]
    removed = [l[1:].strip() for l in diff if l.startswith("-") and not l.startswith("---")]
    return {"added_lines": added[:80], "removed_lines": removed[:80]}


def prioritize_verified_profile_sections(
    sections: list[tuple[str, str]],
    target_text: str,
) -> list[tuple[str, str]]:
    """Reorder saved profile sections by keyword overlap without generating claims."""
    stop_words = {
        "and", "are", "for", "from", "has", "have", "into", "our", "the", "their",
        "this", "that", "with", "you", "your", "will", "who", "what", "when",
    }
    terms = {
        word for word in re.findall(r"[a-z0-9+#.]{2,}", (target_text or "").lower())
        if word not in stop_words
    }
    indexed = [(index, title, content.strip()) for index, (title, content) in enumerate(sections) if content.strip()]
    if not terms:
        return [(title, content) for _, title, content in indexed]

    def relevance(item: tuple[int, str, str]) -> tuple[int, int]:
        index, _title, content = item
        words = set(re.findall(r"[a-z0-9+#.]{2,}", content.lower()))
        return (-len(words & terms), index)

    return [(title, content) for _, title, content in sorted(indexed, key=relevance)]



def _deterministic_resume_assist(payload: ResumeAssistRequest, *, warning: str) -> ResumeAssistResponse:
    jd_details = extract_jd_details(payload.job_description, title_hint=payload.target_role)
    structured = extract_structured_profile(payload.resume_text)
    profile_data = {
        "skills": ", ".join(structured.skills),
        "resume_text": payload.resume_text,
        "education": "\n".join(structured.education),
        "projects": "\n".join(structured.projects),
        "experience": "\n".join(structured.experience),
        "certifications": "\n".join(structured.certifications),
    }
    job_data = {
        "title": jd_details.get("role_title") or payload.target_role or "",
        "description": payload.job_description,
        "required_skills": jd_details.get("required_skills") or [],
        "preferred_skills": jd_details.get("preferred_skills") or [],
        "tags": jd_details.get("keywords") or [],
    }
    match = compute_match(profile_data, job_data)
    matched = match.get("matching_skills") or []
    missing_req = match.get("missing_required_skills") or []
    missing_pref = match.get("missing_preferred_skills") or []
    role_label = jd_details.get("role_title") or payload.target_role or "this role"

    if matched:
        summary = (
            f"Candidate targeting {role_label} with demonstrated experience in {', '.join(matched[:6])} "
            "evidenced in the provided resume."
        )
    else:
        summary = (
            f"Candidate targeting {role_label}. Review your resume to highlight relevant coursework, "
            "projects, or tools that match the posting."
        )

    bullets: list[str] = []
    for ev in (match.get("relevant_projects") or [])[:2]:
        bullets.append(f"Emphasize verified project evidence: {ev}")
    for ev in (match.get("relevant_experience") or [])[:2]:
        bullets.append(f"Emphasize verified experience: {ev}")
    if not bullets and matched:
        bullets.append(f"Lead your top bullets with concrete outcomes using {', '.join(matched[:4])}.")
    if missing_req:
        bullets.append(
            f"TODO (only if true): add verified projects or coursework demonstrating {', '.join(missing_req[:5])}."
        )
    if not bullets:
        bullets.append("Start each bullet with an action verb, what you built, tools used, and measurable outcome.")

    keywords_to_add = list(dict.fromkeys(missing_req + missing_pref))[:10]
    formatting_tips = [
        "Keep the resume to 1 page for internship applications with clear Education, Skills, Projects, and Experience headings.",
        "Only add keywords from 'Keywords to add' if you have verifiable coursework, project, or work evidence for them.",
    ]
    if not structured.skills:
        formatting_tips.append("Add an explicit Technical Skills section so automated screeners and match scoring can verify your stack.")

    return ResumeAssistResponse(
        tailored_summary=summary,
        suggested_bullets=bullets,
        keywords_to_add=keywords_to_add,
        formatting_tips=formatting_tips,
        analysis_mode="deterministic",
        ai_used=False,
        model_used=ALGORITHM_VERSION,
        provider_used="rule_based",
        usage=AIUsageSummary(),
        warning=warning,
    )


async def assist_resume(payload: ResumeAssistRequest) -> ResumeAssistResponse:
    settings = get_settings()
    if not any(provider_configured(provider, settings) for provider in SUPPORTED_PROVIDERS):
        return _deterministic_resume_assist(
            payload,
            warning="No free AI provider is configured; showing rule-based resume tailoring suggestions grounded in your resume.",
        )

    user = f"""TARGET ROLE:
{payload.target_role or '(not specified)'}

JOB DESCRIPTION:
{payload.job_description}

CANDIDATE RESUME:
{payload.resume_text}

Produce tailored, truthful resume assistance. If the resume lacks evidence for a requirement, suggest how to frame existing related experience or mark it as a gap/TODO; do not fabricate."""
    try:
        result = await chat_json_with_meta(
            SYSTEM,
            user,
            task="resume_tailoring",
            validator=_validate_payload,
        )
    except AIServiceError as exc:
        safe_reason = _redact(str(exc), settings)
        return _deterministic_resume_assist(
            payload,
            warning=f"AI resume assistant unavailable ({safe_reason}); showing rule-based suggestions grounded in your resume.",
        )

    raw = result.data
    usage = result.tokens
    return ResumeAssistResponse(
        tailored_summary=str(raw.get("tailored_summary") or ""),
        suggested_bullets=[str(x) for x in (raw.get("suggested_bullets") or []) if str(x).strip()],
        keywords_to_add=[str(x) for x in (raw.get("keywords_to_add") or []) if str(x).strip()],
        formatting_tips=[str(x) for x in (raw.get("formatting_tips") or []) if str(x).strip()],
        analysis_mode="ai",
        ai_used=True,
        model_used=result.model_used,
        provider_used=result.provider,
        usage=AIUsageSummary(
            prompt_tokens=int(usage.get("prompt_tokens", 0) or 0),
            completion_tokens=int(usage.get("completion_tokens", 0) or 0),
            total_tokens=int(usage.get("total_tokens", 0) or 0),
            estimated_cost_inr=float(usage.get("estimated_cost_inr", 0.0) or 0.0),
        ),
    )
