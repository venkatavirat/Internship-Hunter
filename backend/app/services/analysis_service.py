from typing import Any

from ..models.schemas import AIUsageSummary, AnalyzeResponse, JDAnalysis, SkillGapItem, SuitabilityResult
from .ai_errors import AITransientError
from .ai_service import chat_json_with_meta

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


def _validate_payload(raw: dict[str, Any]) -> None:
    analysis = raw.get("analysis")
    suitability = raw.get("suitability")
    if not isinstance(analysis, dict) or not isinstance(suitability, dict):
        raise AITransientError("AI response is missing analysis or suitability object")
    if not isinstance(suitability.get("score"), (int, float)):
        raise AITransientError("AI response is missing a numeric suitability score")
    if not str(suitability.get("verdict") or "").strip():
        raise AITransientError("AI response is missing a suitability verdict")
    if not isinstance(analysis.get("required_skills"), list):
        raise AITransientError("AI response is missing required_skills list")


def _clamp_score(value: Any) -> int:
    try:
        n = int(value)
    except Exception:
        n = 0
    return max(0, min(100, n))


def _normalize(
    raw: dict[str, Any],
    model_used: str,
    *,
    provider_used: str = "",
    usage: dict[str, Any] | None = None,
    warning: str = "",
) -> AnalyzeResponse:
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
    usage_data = usage or {}
    return AnalyzeResponse(
        analysis=analysis,
        suitability=suitability,
        model_used=model_used,
        provider_used=provider_used,
        usage=AIUsageSummary(
            prompt_tokens=int(usage_data.get("prompt_tokens", 0) or 0),
            completion_tokens=int(usage_data.get("completion_tokens", 0) or 0),
            total_tokens=int(usage_data.get("total_tokens", 0) or 0),
            estimated_cost_inr=float(usage_data.get("estimated_cost_inr", 0.0) or 0.0),
        ),
        warning=warning,
    )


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
    result = await chat_json_with_meta(
        SYSTEM,
        user,
        task="job_description_analysis",
        validator=_validate_payload,
    )
    return _normalize(
        result.data,
        result.model_used,
        provider_used=result.provider,
        usage=result.tokens,
    )
