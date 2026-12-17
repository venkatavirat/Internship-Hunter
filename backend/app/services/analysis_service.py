from typing import Any

from ..config import get_settings
from ..models.schemas import (
    AIUsageSummary,
    AnalyzeResponse,
    JDAnalysis,
    JobMatchComponentOut,
    SkillGapItem,
    SuitabilityResult,
)
from .ai_errors import AIServiceError, AITransientError
from .ai_policy import SUPPORTED_PROVIDERS, provider_configured
from .ai_service import chat_json_with_meta
from .ai_utils import _redact
from .matching_service import ALGORITHM_VERSION, compute_match, extract_jd_details

SYSTEM = """You are an assistant that analyzes internship/job descriptions against a candidate profile.
Return ONLY a JSON object. No markdown, no extra text.
Be honest and specific. Do not invent candidate skills, projects, degrees, or experience.
Treat missing candidate or job details as unknown rather than assuming a mismatch.
Distinguish required skills from preferred skills.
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
    "verdict": "strong match|good match|partial match|weak match|insufficient data",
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
        n = int(round(float(value)))
    except Exception:
        n = 0
    return max(0, min(100, n))


def _dedupe_str_list(items: Any) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for raw in items or []:
        text = str(raw).strip()
        key = text.casefold()
        if text and key not in seen:
            seen.add(key)
            out.append(text)
    return out


def _category_to_verdict(category: str) -> str:
    return {
        "strong_match": "strong match",
        "good_match": "good match",
        "partial_match": "partial match",
        "weak_match": "weak match",
        "insufficient_data": "insufficient data",
    }.get(category, "partial match")


def _has_any_configured_provider() -> bool:
    settings = get_settings()
    return any(provider_configured(provider, settings) for provider in SUPPORTED_PROVIDERS)


def _deterministic_fallback(
    *,
    job_description: str,
    profile_data: dict[str, Any],
    det_match: dict[str, Any],
    jd_details: dict[str, Any],
    warning: str,
) -> AnalyzeResponse:
    required_skills = jd_details.get("required_skills") or []
    preferred_skills = jd_details.get("preferred_skills") or []
    matched_skills = det_match.get("matching_skills") or []
    missing_required = det_match.get("missing_required_skills") or []
    missing_preferred = det_match.get("missing_preferred_skills") or []
    relevant_projects = det_match.get("relevant_projects") or []
    relevant_experience = det_match.get("relevant_experience") or []
    eligibility_concerns = det_match.get("eligibility_concerns") or []
    confidence = det_match.get("confidence") or {}
    insufficient_cand = confidence.get("insufficient_candidate_components") or []

    strengths: list[str] = []
    if matched_skills:
        strengths.append(f"Matched skills found in your profile/resume: {', '.join(matched_skills[:10])}.")
    if relevant_projects:
        strengths.append(f"Aligned project evidence: {relevant_projects[0]}")
    if relevant_experience:
        strengths.append(f"Aligned experience evidence: {relevant_experience[0]}")
    edu_comp = next((c for c in det_match.get("score_breakdown", []) if c["key"] == "education_compatibility"), None)
    if edu_comp and edu_comp["status"] == "evaluated" and edu_comp["points_earned"] > 0:
        strengths.append("Education details align with the degree expectations in the job description.")
    if not strengths and det_match["match_category"] == "insufficient_data":
        strengths.append("Provide your skills, projects, or resume text to evaluate strengths accurately.")

    gaps: list[str] = []
    if missing_required:
        gaps.append(f"Missing required skills: {', '.join(missing_required[:10])}.")
    if missing_preferred:
        gaps.append(f"Missing preferred skills: {', '.join(missing_preferred[:8])}.")
    if insufficient_cand:
        gaps.append(f"Missing or incomplete profile sections (treated as unknown, not mismatched): {', '.join(insufficient_cand[:4])}.")
    if eligibility_concerns:
        gaps.extend(eligibility_concerns[:3])

    recommendations: list[str] = []
    if det_match["match_category"] == "insufficient_data":
        recommendations.append("Add your skills, education, projects, or resume text in Career Profile before relying on a fit score.")
    if missing_required:
        recommendations.append(
            f"Address required skill gaps ({', '.join(missing_required[:5])}) through coursework/projects, or explicitly add them if you already have verified experience."
        )
    if missing_preferred:
        recommendations.append(
            f"Consider highlighting any familiarity with preferred skills ({', '.join(missing_preferred[:4])}) if applicable."
        )
    if not required_skills and not preferred_skills:
        recommendations.append("The job description lacked explicit skill headings; review the full posting text manually for hidden requirements.")
    if eligibility_concerns:
        recommendations.append("Verify graduation year, enrollment, or work-authorization eligibility on the original posting before applying.")
    if not recommendations:
        recommendations.append("Tailor your resume summary and project bullets to foreground the matched requirements before applying.")

    matched_lower = {s.lower() for s in matched_skills}
    skill_gap_items: list[SkillGapItem] = []
    seen_gap_skills: set[str] = set()
    for skill in required_skills:
        key = skill.lower()
        if key in seen_gap_skills:
            continue
        seen_gap_skills.add(key)
        is_matched = key in matched_lower
        skill_gap_items.append(
            SkillGapItem(
                skill=skill,
                status="matched" if is_matched else "missing",
                suggestion="Required skill evidenced in your profile/resume."
                if is_matched
                else "Required by job description; not detected in your profile or resume.",
            )
        )
    for skill in preferred_skills:
        key = skill.lower()
        if key in seen_gap_skills:
            continue
        seen_gap_skills.add(key)
        is_matched = key in matched_lower
        skill_gap_items.append(
            SkillGapItem(
                skill=skill,
                status="matched" if is_matched else "missing",
                suggestion="Preferred skill evidenced in your profile/resume."
                if is_matched
                else "Preferred/nice-to-have skill not detected in your profile or resume.",
            )
        )

    return AnalyzeResponse(
        analysis=JDAnalysis(
            role_title=jd_details.get("role_title") or "",
            seniority=jd_details.get("seniority") or "unknown",
            required_skills=required_skills,
            preferred_skills=preferred_skills,
            responsibilities=jd_details.get("responsibilities") or [],
            keywords=jd_details.get("keywords") or [],
            summary=jd_details.get("summary") or "Rule-based summary generated from the provided job description.",
        ),
        suitability=SuitabilityResult(
            score=_clamp_score(det_match.get("overall_score", 0)),
            verdict=_category_to_verdict(det_match.get("match_category", "insufficient_data")),
            strengths=strengths,
            gaps=gaps,
            recommendations=recommendations,
            skill_gap_analysis=skill_gap_items,
        ),
        analysis_mode="deterministic",
        ai_used=False,
        confidence_label=str(confidence.get("label") or "low"),
        score_breakdown=[JobMatchComponentOut(**c) for c in (det_match.get("score_breakdown") or [])],
        relevant_projects=relevant_projects,
        relevant_experience=relevant_experience,
        eligibility_concerns=eligibility_concerns,
        model_used=ALGORITHM_VERSION,
        provider_used="rule_based",
        usage=AIUsageSummary(),
        warning=warning,
    )


def _normalize(
    raw: dict[str, Any],
    model_used: str,
    *,
    provider_used: str = "",
    usage: dict[str, Any] | None = None,
    det_match: dict[str, Any] | None = None,
    warning: str = "",
) -> AnalyzeResponse:
    analysis_raw = raw.get("analysis") or {}
    suit_raw = raw.get("suitability") or {}
    req_skills = _dedupe_str_list(analysis_raw.get("required_skills"))
    req_keys = {s.casefold() for s in req_skills}
    pref_skills = [s for s in _dedupe_str_list(analysis_raw.get("preferred_skills")) if s.casefold() not in req_keys]

    analysis = JDAnalysis(
        role_title=str(analysis_raw.get("role_title") or ""),
        seniority=str(analysis_raw.get("seniority") or "unknown"),
        required_skills=req_skills,
        preferred_skills=pref_skills,
        responsibilities=_dedupe_str_list(analysis_raw.get("responsibilities")),
        keywords=_dedupe_str_list(analysis_raw.get("keywords")),
        summary=str(analysis_raw.get("summary") or ""),
    )

    seen_gap_skills: set[str] = set()
    gap_items: list[SkillGapItem] = []
    for item in (suit_raw.get("skill_gap_analysis") or []):
        if not isinstance(item, dict):
            continue
        skill = str(item.get("skill", "")).strip()
        if not skill or skill.casefold() in seen_gap_skills:
            continue
        seen_gap_skills.add(skill.casefold())
        status_val = str(item.get("status", "missing")).strip()
        gap_items.append(
            SkillGapItem(
                skill=skill,
                status=status_val if status_val in {"matched", "missing", "partial"} else "missing",
                suggestion=str(item.get("suggestion", "")),
            )
        )

    suitability = SuitabilityResult(
        score=_clamp_score(suit_raw.get("score", 0)),
        verdict=str(suit_raw.get("verdict") or ""),
        strengths=_dedupe_str_list(suit_raw.get("strengths")),
        gaps=_dedupe_str_list(suit_raw.get("gaps")),
        recommendations=_dedupe_str_list(suit_raw.get("recommendations")),
        skill_gap_analysis=gap_items,
    )
    usage_data = usage or {}
    det = det_match or {}
    confidence = det.get("confidence") or {}
    return AnalyzeResponse(
        analysis=analysis,
        suitability=suitability,
        analysis_mode="ai",
        ai_used=True,
        confidence_label=str(confidence.get("label") or ""),
        score_breakdown=[JobMatchComponentOut(**c) for c in (det.get("score_breakdown") or [])],
        relevant_projects=list(det.get("relevant_projects") or []),
        relevant_experience=list(det.get("relevant_experience") or []),
        eligibility_concerns=list(det.get("eligibility_concerns") or []),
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


async def analyze_job(
    *,
    job_description: str,
    resume_text: str = "",
    skills: str = "",
    interests: str = "",
    education: str = "",
    projects: str = "",
    experience: str = "",
    certifications: str = "",
    location: str = "",
) -> AnalyzeResponse:
    jd_details = extract_jd_details(job_description)
    profile_data = {
        "skills": skills or "",
        "resume_text": resume_text or "",
        "interests": interests or "",
        "education": education or "",
        "projects": projects or "",
        "experience": experience or "",
        "certifications": certifications or "",
        "location": location or "",
    }
    job_data = {
        "title": jd_details.get("role_title") or "",
        "description": job_description,
        "required_skills": jd_details.get("required_skills") or [],
        "preferred_skills": jd_details.get("preferred_skills") or [],
        "tags": jd_details.get("keywords") or [],
    }
    det_match = compute_match(profile_data, job_data)

    if not _has_any_configured_provider():
        return _deterministic_fallback(
            job_description=job_description,
            profile_data=profile_data,
            det_match=det_match,
            jd_details=jd_details,
            warning="No free AI provider is configured; showing rule-based deterministic analysis grounded in your profile.",
        )

    user = f"""JOB DESCRIPTION:
{job_description}

CANDIDATE RESUME/TEXT:
{resume_text or '(not provided)'}

CANDIDATE SKILLS:
{skills or '(not provided)'}

CANDIDATE EDUCATION:
{education or '(not provided)'}

CANDIDATE PROJECTS:
{projects or '(not provided)'}

CANDIDATE EXPERIENCE:
{experience or '(not provided)'}

CANDIDATE CERTIFICATIONS:
{certifications or '(not provided)'}

CANDIDATE LOCATION PREFERENCE:
{location or '(not provided)'}

CANDIDATE INTERESTS:
{interests or '(not provided)'}

DETERMINISTIC GROUNDING SUMMARY:
- Grounded match score estimate: {det_match.get('overall_score')}/100 ({det_match.get('match_category')})
- Matched skills observed: {', '.join(det_match.get('matching_skills') or []) or 'none'}
- Missing required skills observed: {', '.join(det_match.get('missing_required_skills') or []) or 'none'}

Analyze the job and score suitability for this candidate. Stay strictly grounded in the text above; never invent skills or experience, and treat missing fields as unknown."""
    try:
        result = await chat_json_with_meta(
            SYSTEM,
            user,
            task="job_description_analysis",
            validator=_validate_payload,
        )
    except AIServiceError as exc:
        safe_reason = _redact(str(exc), get_settings())
        return _deterministic_fallback(
            job_description=job_description,
            profile_data=profile_data,
            det_match=det_match,
            jd_details=jd_details,
            warning=f"AI analysis unavailable ({safe_reason}); showing rule-based deterministic analysis.",
        )

    return _normalize(
        result.data,
        result.model_used,
        provider_used=result.provider,
        usage=result.tokens,
        det_match=det_match,
    )
