from typing import Any

from ..models.schemas import AnalyzeResponse, JDAnalysis, SkillGapItem, SuitabilityResult
from .ai_service import chat_json


SYSTEM = """You are an assistant that analyzes internship/job descriptions against a candidate profile.
Return ONLY a JSON object. No markdown, no extra text.
Be honest and specific. Do not invent candidate experience.
Use this exact schema:
{
  "analysis": {
    "role_title": "string",
    "seniority": "intern|junior|mid|senior|unknown",
    "required_skills": ["string"],
    "preferred_skills": ["string"],
    "responsibilities": ["string"],
    "keywords": ["string"],
    "summary": "string"
  },
  "suitability": {
    "score": 0-100 integer,
    "verdict": "strong match|good match|partial match|weak match",
    "strengths": ["string"],
    "gaps": ["string"],
    "recommendations": ["string"],
    "skill_gap_analysis": [{"skill": "string", "status": "matched|missing|partial", "suggestion": "string"}]
  }
}"""


def _clamp_score(value: Any) -> int:
    try:
        n = int(value)
    except Exception:
        n = 0
    return max(0, min(100, n))


def _normalize(raw: dict[str, Any], model_used: str, warning: str = "") -> AnalyzeResponse:
    analysis_raw = raw.get("analysis") or {}
    suit_raw = raw.get("suitability") or {}
    analysis = JDAnalysis(
        role_title=str(analysis_raw.get("role_title") or ""),
        seniority=str(analysis_raw.get("seniority") or "unknown"),
        required_skills=[str(x) for x in (analysis_raw.get("required_skills") or []) if str(x).strip()],
        preferred_skills=[str(x) for x in (analysis_raw.get("preferred_skills") or []) if str(x).strip()],
        responsibilities=[str(x) for x in (analysis_raw.get("responsibilities") or []) if str(x).strip()],
        keywords=[str(x) for x in (analysis_raw.get("keywords") or []) if str(x).strip()],
        summary=str(analysis_raw.get("summary") or ""),
    )
    suitability = SuitabilityResult(
        score=_clamp_score(suit_raw.get("score", 0)),
        verdict=str(suit_raw.get("verdict") or ""),
        strengths=[str(x) for x in (suit_raw.get("strengths") or []) if str(x).strip()],
        gaps=[str(x) for x in (suit_raw.get("gaps") or []) if str(x).strip()],
        recommendations=[str(x) for x in (suit_raw.get("recommendations") or []) if str(x).strip()],
        skill_gap_analysis=[
            SkillGapItem(
                skill=str(item.get("skill", "")).strip(),
                status=(
                    str(item.get("status", "missing")).strip()
                    if str(item.get("status", "")).strip() in {"matched", "missing", "partial"}
                    else "missing"
                ),
                suggestion=str(item.get("suggestion", "")),
            )
            for item in (suit_raw.get("skill_gap_analysis") or [])
            if isinstance(item, dict) and str(item.get("skill", "")).strip()
        ],
    )
    return AnalyzeResponse(analysis=analysis, suitability=suitability, model_used=model_used, warning=warning)


async def analyze_job(*, job_description: str, resume_text: str, skills: str, interests: str) -> AnalyzeResponse:
    user = f"""JOB DESCRIPTION:
{job_description}

CANDIDATE RESUME/TEXT:
{resume_text or '(not provided)'}

CANDIDATE SKILLS:
{skills or '(not provided)'}

CANDIDATE INTERESTS:
{interests or '(not provided)'}

Analyze the job and score suitability for this candidate. Be specific and evidence-based."""
    raw, model_used = await chat_json(SYSTEM, user)
    return _normalize(raw, model_used)
