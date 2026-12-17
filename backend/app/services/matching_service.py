import hashlib
import html
import json
import re
from typing import Any

from ..config import get_settings
from .ai_errors import AIServiceError
from .ai_service import chat_json_with_meta

WEIGHTS = {
    "required_technical_skills": 35,
    "preferred_skills": 10,
    "relevant_projects": 15,
    "relevant_experience": 15,
    "education_compatibility": 10,
    "internship_eligibility": 5,
    "location_work_mode": 10,
}
ALGORITHM_VERSION = "deterministic_v3"

STOPWORDS = {
    "a","an","and","the","to","for","with","in","of","on","at","by","or","as","is","are","be",
    "you","we","our","your","will","role","job","intern","internship","candidate","looking",
    "required","preferred","plus","nice","have","good","knowledge","ability","skills","skill",
    "experience","work","team","using","use","from","this","that","etc","responsibilities",
}

KNOWN_SKILLS = {
    "python","java","javascript","typescript","react","node","node.js","next.js","sql","postgres","postgresql",
    "mysql","mongodb","fastapi","django","flask","aws","gcp","azure","docker","kubernetes","git","linux",
    "html","css","rest","api","apis","pandas","numpy","scikit-learn","machine learning","ml","ai",
    "data analysis","excel","tableau","power bi","c++","c#","go","rust","php","ruby","spring",
    "graphql","redis","kafka","spark","hadoop","figma","ui","ux","testing","pytest","jest","tailwind",
    "vue","angular","svelte","ci/cd","terraform",
}

DEGREE_TOKENS = ["b.tech","btech","b.e","be","bsc","b.sc","bachelor","m.tech","mtech","msc","m.sc","master","phd","mba","bca","mca","degree","computer science","engineering"]
ELIGIBILITY_PATTERNS = [
    r"work authorization", r"authorized to work", r"visa", r"sponsorship", r"citizen", r"citizenship",
    r"graduat(?:e|ion) (?:year|date)?", r"pass(?:ing)? out", r"final year", r"currently enrolled",
    r"must be", r"only .* students", r"no sponsorship", r"security clearance",
]
PREF_HINTS_REMOTE = ["remote", "work from home", "wfh", "anywhere"]
PREF_HINTS_ONSITE = ["onsite", "on-site", "office", "in-person"]
PREF_HINTS_HYBRID = ["hybrid"]


def _norm(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").strip().lower())


def _tokens(text: str) -> list[str]:
    raw = re.findall(r"[a-zA-Z][a-zA-Z0-9+.#/-]{1,}", (text or "").lower())
    out, seen = [], set()
    for t in raw:
        t = t.strip(".-/")
        if len(t) < 2 or t in STOPWORDS or t in seen:
            continue
        seen.add(t); out.append(t)
    return out


def _split_csvish(text: str) -> list[str]:
    parts = re.split(r"[\n,;|/•]+", text or "")
    out, seen = [], set()
    for p in parts:
        s = re.sub(r"\s+", " ", p).strip(" -\t")
        k = s.lower()
        if not s or k in seen:
            continue
        seen.add(k); out.append(s)
    return out


def _extract_known_skills(text: str) -> list[str]:
    low = _norm(text)
    found, seen = [], set()
    for skill in KNOWN_SKILLS:
        pattern = rf"(?<![a-z0-9]){re.escape(skill)}(?![a-z0-9])" if len(skill) <= 3 or "." in skill else rf"\b{re.escape(skill)}\b"
        if re.search(pattern, low) and skill not in seen:
            seen.add(skill); found.append(skill)
    for tok in _tokens(text):
        if tok in {"sql","aws","gcp","git","api","ml","ai","ui","ux"} and tok not in seen:
            seen.add(tok); found.append(tok)
    return found


def _has_phrase(hay: str, needle: str) -> bool:
    n = _norm(needle)
    if not n:
        return False
    return re.search(rf"(?<![a-z0-9]){re.escape(n)}(?![a-z0-9])", hay) is not None


def _collect_candidate(profile: dict[str, Any]) -> dict[str, Any]:
    skills = _split_csvish(profile.get("skills", ""))
    skill_tokens = {_norm(s) for s in skills} | {_norm(s) for s in _extract_known_skills(profile.get("skills", ""))}
    text_blobs = {
        "resume": profile.get("resume_text", "") or "",
        "projects": profile.get("projects", "") or "",
        "experience": profile.get("experience", "") or "",
        "education": profile.get("education", "") or "",
        "interests": profile.get("interests", "") or "",
        "certifications": profile.get("certifications", "") or "",
        "location": profile.get("location", "") or "",
    }
    skill_evidence = "\n".join(
        str(profile.get(key) or "")
        for key in ("skills", "resume_text", "projects", "experience", "education", "certifications")
    )
    combined = "\n".join([skill_evidence, text_blobs["interests"], text_blobs["location"]])
    skill_tokens = set(_tokens(skill_evidence)) | set(_extract_known_skills(skill_evidence))
    pref_blob = text_blobs["interests"].lower()
    preferred_modes = set()
    if any(h in pref_blob for h in PREF_HINTS_REMOTE): preferred_modes.add("remote")
    if any(h in pref_blob for h in PREF_HINTS_HYBRID): preferred_modes.add("hybrid")
    if any(h in pref_blob for h in PREF_HINTS_ONSITE): preferred_modes.add("onsite")
    return {
        "skills": skills,
        "skill_tokens": skill_tokens,
        "combined_text": _norm(combined),
        "skill_evidence": _norm(skill_evidence),
        "blobs": {k: _norm(v) for k, v in text_blobs.items()},
        "has_skills": bool(_norm(skill_evidence)),
        "has_projects": bool(_norm(text_blobs["projects"])),
        "has_experience": bool(_norm(text_blobs["experience"])),
        "has_education": bool(_norm(text_blobs["education"])),
        "has_location_pref": bool(_norm(text_blobs["location"]) or preferred_modes),
        "preferred_modes": preferred_modes,
        "location_text": _norm(text_blobs["location"]),
    }


_REQ_INLINE_RE = re.compile(
    r"\b(?:required(?:\s+(?:technical\s+)?skills?)?|must[- ]have|requirements?|minimum\s+qualifications?|qualifications?)\s*(?:[:\-]\s*|\n\s*)([^.!?\n;]{1,300})",
    flags=re.IGNORECASE,
)
_PREF_INLINE_RE = re.compile(
    r"\b(?:preferred(?:\s+(?:technical\s+)?skills?)?|nice[- ]to[- ]have|bonus(?:\s+skills?)?|desirable|preferred\s+qualifications?)\s*(?:[:\-]\s*|\n\s*)([^.!?\n;]{1,300})",
    flags=re.IGNORECASE,
)
_SECTION_HEADER_RE = re.compile(
    r"^\s*(?P<label>[a-z][a-z0-9 &/'-]{1,45})\s*:?\s*$",
    flags=re.IGNORECASE,
)
_REQ_HEADERS = {
    "required", "required skills", "required technical skills", "requirements",
    "must have", "must-have", "qualifications", "minimum qualifications", "what you bring",
}
_PREF_HEADERS = {
    "preferred", "preferred skills", "preferred qualifications",
    "nice to have", "nice-to-have", "bonus", "bonus skills", "desirable",
}
_RESP_HEADERS = {
    "responsibilities", "key responsibilities", "what you will do", "what you'll do",
    "duties", "role overview", "the role",
}


def _extract_multiline_blocks(plain_desc: str, target_headers: set[str]) -> list[str]:
    lines = plain_desc.splitlines()
    blocks: list[str] = []
    collecting = False
    current: list[str] = []
    for raw in lines:
        stripped = raw.strip()
        if not stripped:
            if collecting and current:
                blocks.append(" ".join(current))
                current = []
            collecting = False
            continue
        header_candidate = stripped.rstrip(":").strip().lower()
        if (stripped.endswith(":") or len(stripped.split()) <= 5) and (
            header_candidate in _REQ_HEADERS
            or header_candidate in _PREF_HEADERS
            or header_candidate in _RESP_HEADERS
            or header_candidate in {"about us", "about the role", "benefits", "compensation", "perks", "how to apply", "overview", "summary"}
        ):
            if collecting and current:
                blocks.append(" ".join(current))
                current = []
            collecting = header_candidate in target_headers
            continue
        if collecting:
            current.append(stripped.lstrip("-*• "))
    if collecting and current:
        blocks.append(" ".join(current))
    return blocks


def extract_jd_details(job_description: str, *, title_hint: str = "") -> dict[str, Any]:
    """Deterministically extract grounded JD fields from raw job description text."""
    plain = html.unescape(re.sub(r"<[^>]+>", "\n", job_description or ""))
    lines = [re.sub(r"\s+", " ", line).strip(" \t-*•") for line in plain.splitlines()]
    non_empty = [line for line in lines if line]

    role_title = title_hint.strip()
    if not role_title:
        for line in non_empty[:5]:
            if line.lower().startswith("title:"):
                role_title = line.split(":", 1)[1].strip()[:150]
                break
    if not role_title and non_empty:
        first = non_empty[0]
        if len(first) <= 90 and not first.lower().startswith(("http://", "https://", "we are ", "about ")):
            role_title = first[:120]

    low_all = plain.lower()
    if any(tok in low_all for tok in ("intern", "internship", "co-op", "coop")):
        seniority = "intern"
    elif any(tok in low_all for tok in ("junior", "entry level", "entry-level", "new grad", "graduate")):
        seniority = "junior"
    elif any(tok in low_all for tok in ("senior", "staff ", "principal", "lead ")):
        seniority = "senior"
    elif any(tok in low_all for tok in ("mid-level", "mid level", "3+ years", "4+ years")):
        seniority = "mid"
    else:
        seniority = "unknown"

    req_blocks = _REQ_INLINE_RE.findall(plain) + _extract_multiline_blocks(plain, _REQ_HEADERS)
    pref_blocks = _PREF_INLINE_RE.findall(plain) + _extract_multiline_blocks(plain, _PREF_HEADERS)

    required_skills: list[str] = []
    seen_req: set[str] = set()
    for block in req_blocks:
        for skill in _extract_known_skills(block):
            if skill.lower() not in seen_req:
                seen_req.add(skill.lower())
                required_skills.append(skill)

    preferred_skills: list[str] = []
    seen_pref: set[str] = set()
    for block in pref_blocks:
        for skill in _extract_known_skills(block):
            if skill.lower() not in seen_req and skill.lower() not in seen_pref:
                seen_pref.add(skill.lower())
                preferred_skills.append(skill)

    # Extract responsibilities only from explicit responsibility sections or bullet lines.
    resp_lines: list[str] = []
    in_resp = False
    for raw in plain.splitlines():
        stripped = raw.strip()
        if not stripped:
            in_resp = False
            continue
        header_candidate = stripped.rstrip(":").strip().lower()
        if (stripped.endswith(":") or len(stripped.split()) <= 5) and (
            header_candidate in _RESP_HEADERS
            or header_candidate in _REQ_HEADERS
            or header_candidate in _PREF_HEADERS
        ):
            in_resp = header_candidate in _RESP_HEADERS
            continue
        if in_resp:
            cleaned = re.sub(r"\s+", " ", stripped.lstrip("-*• ")).strip()
            if cleaned and cleaned not in resp_lines:
                resp_lines.append(cleaned[:220])
                if len(resp_lines) >= 6:
                    break

    all_keywords = list(dict.fromkeys(required_skills + preferred_skills + _extract_known_skills(plain)))[:18]
    summary_parts = []
    if role_title:
        summary_parts.append(f"Role: {role_title}" + (f" ({seniority})" if seniority != "unknown" else "") + ".")
    if required_skills:
        summary_parts.append(f"Explicitly listed required skills: {', '.join(required_skills[:8])}.")
    else:
        summary_parts.append("No explicit required-skill list was detected in the job description.")
    if preferred_skills:
        summary_parts.append(f"Preferred skills mentioned: {', '.join(preferred_skills[:6])}.")

    return {
        "role_title": role_title,
        "seniority": seniority,
        "required_skills": required_skills[:12],
        "preferred_skills": preferred_skills[:10],
        "responsibilities": resp_lines,
        "keywords": all_keywords,
        "summary": " ".join(summary_parts).strip(),
    }


def _collect_job(job: dict[str, Any]) -> dict[str, Any]:
    title = str(job.get("title") or "")
    desc = str(job.get("description") or "")
    tags = job.get("tags") or []
    if isinstance(tags, str):
        tags = _split_csvish(tags)
    req_skills = job.get("required_skills") or []
    if isinstance(req_skills, str):
        req_skills = _split_csvish(req_skills)
    explicit_required = [str(s).strip() for s in req_skills if str(s).strip()]
    explicit_preferred = [str(s).strip() for s in (job.get("preferred_skills") or []) if str(s).strip()]
    plain_desc = html.unescape(re.sub(r"<[^>]+>", "\n", desc))
    required_sections = _REQ_INLINE_RE.findall(plain_desc) + _extract_multiline_blocks(plain_desc, _REQ_HEADERS)
    preferred_sections = _PREF_INLINE_RE.findall(plain_desc) + _extract_multiline_blocks(plain_desc, _PREF_HEADERS)

    def skills_from_sections(sections: list[str], candidates: list[str]) -> list[str]:
        found: list[str] = []
        seen: set[str] = set()
        for section in sections:
            for candidate_skill in candidates:
                skill = str(candidate_skill).strip()
                if skill and _has_phrase(_norm(section), skill) and skill.lower() not in seen:
                    found.append(skill)
                    seen.add(skill.lower())
            for skill in _extract_known_skills(section):
                if skill.lower() not in seen:
                    found.append(skill)
                    seen.add(skill.lower())
        return found

    explicit_required = skills_from_sections(required_sections, explicit_required + [str(tag) for tag in tags])
    explicit_preferred = list(dict.fromkeys(
        skills_from_sections(preferred_sections, explicit_preferred + [str(tag) for tag in tags])
    ))
    required_keys = {skill.lower() for skill in explicit_required}
    explicit_preferred = [skill for skill in explicit_preferred if skill.lower() not in required_keys]
    explicit_required = explicit_required[:12]
    explicit_preferred = [p for p in explicit_preferred if p.lower() not in {s.lower() for s in explicit_required}][:10]
    combined = _norm("\n".join([title, desc, " ".join(map(str, tags)), str(job.get("location") or ""), str(job.get("country") or ""), str(job.get("work_mode") or "")]))
    eligibility_constraints = []
    for pat in ELIGIBILITY_PATTERNS:
        m = re.search(pat, combined, flags=re.IGNORECASE)
        if m:
            val = m.group(0)
            if val.lower() not in {c.lower() for c in eligibility_constraints}:
                eligibility_constraints.append(val)
    role_tokens = set(_tokens(f"{title} {' '.join(explicit_required[:5])}"))
    return {
        "title": title,
        "description": desc,
        "required": explicit_required,
        "preferred": explicit_preferred,
        "required_text": _norm(" ".join(required_sections)),
        "combined_text": combined,
        "tokens": set(_tokens(combined)),
        "role_tokens": role_tokens,
        "work_mode": _norm(str(job.get("work_mode") or "unknown")),
        "location": _norm(str(job.get("location") or "")),
        "country": _norm(str(job.get("country") or "")),
        "category": _norm(str(job.get("category") or "")),
        "eligibility_constraints": eligibility_constraints[:8],
        "has_requirements": bool(explicit_required or explicit_preferred or _norm(desc)),
    }
def _skill_match(candidate: dict, skill: str) -> bool:
    hay = candidate["skill_evidence"]
    if _has_phrase(hay, skill):
        return True
    toks = set(_tokens(skill))
    if not toks:
        return False
    # require all tokens for multi-word skills, any? use all for short phrases
    if len(toks) == 1:
        return list(toks)[0] in candidate["skill_tokens"]
    return toks.issubset(candidate["skill_tokens"])


def _component_required_skills(candidate: dict, job: dict) -> dict:
    required = job["required"]
    if not required:
        return {
            "key": "required_technical_skills",
            "label": "Required technical skills",
            "weight": WEIGHTS["required_technical_skills"],
            "status": "insufficient_job_data",
            "points_earned": 0,
            "points_possible": 0,
            "matched": [],
            "missing": [],
            "notes": ["Job listing did not provide explicit required skills; this component was not treated as failed."],
        }
    if not candidate["has_skills"]:
        return {
            "key": "required_technical_skills",
            "label": "Required technical skills",
            "weight": WEIGHTS["required_technical_skills"],
            "status": "insufficient_candidate_data",
            "points_earned": 0,
            "points_possible": 0,
            "matched": [],
            "missing": [],
            "notes": ["Candidate profile/resume has no skill evidence to verify required skills."],
        }
    matched = [s for s in required if _skill_match(candidate, s)]
    missing = [s for s in required if s not in matched]
    ratio = len(matched) / max(1, len(required))
    earned = round(WEIGHTS["required_technical_skills"] * ratio, 2)
    return {
        "key": "required_technical_skills",
        "label": "Required technical skills",
        "weight": WEIGHTS["required_technical_skills"],
        "status": "evaluated",
        "points_earned": earned,
        "points_possible": WEIGHTS["required_technical_skills"],
        "matched": matched,
        "missing": missing,
        "notes": [f"Matched {len(matched)} of {len(required)} explicit/identified required skills."],
    }


def _component_preferred_skills(candidate: dict, job: dict) -> dict:
    preferred = job["preferred"]
    if not preferred:
        return {
            "key": "preferred_skills",
            "label": "Preferred skills",
            "weight": WEIGHTS["preferred_skills"],
            "status": "insufficient_job_data",
            "points_earned": 0,
            "points_possible": 0,
            "matched": [],
            "missing": [],
            "notes": ["No preferred skills were identified in the job listing; not treated as a failure."],
        }
    if not candidate["has_skills"]:
        return {
            "key": "preferred_skills",
            "label": "Preferred skills",
            "weight": WEIGHTS["preferred_skills"],
            "status": "insufficient_candidate_data",
            "points_earned": 0,
            "points_possible": 0,
            "matched": [],
            "missing": [],
            "notes": ["Candidate profile is empty; preferred skills cannot be verified."],
        }
    matched = [s for s in preferred if _skill_match(candidate, s)]
    missing = [s for s in preferred if s not in matched]
    ratio = len(matched) / max(1, len(preferred))
    return {
        "key": "preferred_skills",
        "label": "Preferred skills",
        "weight": WEIGHTS["preferred_skills"],
        "status": "evaluated",
        "points_earned": round(WEIGHTS["preferred_skills"] * ratio, 2),
        "points_possible": WEIGHTS["preferred_skills"],
        "matched": matched,
        "missing": missing,
        "notes": [f"Matched {len(matched)} of {len(preferred)} preferred skills."],
    }


def _evidence_lines(text: str, role_tokens: set[str], limit: int = 3) -> list[str]:
    lines = [re.sub(r"\s+", " ", l).strip(" -\t") for l in re.split(r"[\n\r]+|(?<=[.!?])\s+", text or "") if re.sub(r"\s+", " ", l).strip(" -\t")]
    scored = []
    for line in lines:
        low = line.lower()
        toks = set(_tokens(low))
        overlap = len(toks & role_tokens)
        if overlap > 0:
            scored.append((overlap, line[:180]))
    scored.sort(key=lambda x: (-x[0], x[1].lower()))
    out = []
    seen = set()
    for _, line in scored:
        k = line.lower()
        if k in seen:
            continue
        seen.add(k); out.append(line)
        if len(out) >= limit:
            break
    return out
def _component_projects(candidate: dict, job: dict) -> dict:
    weight = WEIGHTS["relevant_projects"]
    role_tokens = job["role_tokens"] or job["tokens"]
    if not job["has_requirements"]:
        return {"key": "relevant_projects", "label": "Relevant projects", "weight": weight, "status": "insufficient_job_data", "points_earned": 0, "points_possible": 0, "matched": [], "missing": [], "notes": ["Job description lacks enough detail to evaluate project relevance."]}
    if not candidate["has_projects"]:
        return {"key": "relevant_projects", "label": "Relevant projects", "weight": weight, "status": "insufficient_candidate_data", "points_earned": 0, "points_possible": 0, "matched": [], "missing": [], "notes": ["No projects found in profile/resume; cannot verify project relevance."]}
    evidence = _evidence_lines(candidate["blobs"]["projects"] + "\n" + candidate["blobs"]["resume"], role_tokens)
    overlap = len(set(_tokens(candidate["blobs"]["projects"])) & role_tokens)
    if not evidence and overlap == 0:
        return {"key": "relevant_projects", "label": "Relevant projects", "weight": weight, "status": "evaluated", "points_earned": 0, "points_possible": weight, "matched": [], "missing": [], "notes": ["Projects were provided but no clear alignment to the role keywords was found."]}
    ratio = min(1.0, (0.5 if evidence else 0.0) + min(0.5, overlap / 6))
    return {"key": "relevant_projects", "label": "Relevant projects", "weight": weight, "status": "evaluated", "points_earned": round(weight * ratio, 2), "points_possible": weight, "matched": evidence, "missing": [], "notes": [f"Found {len(evidence)} project/portfolio evidence line(s) aligned to role keywords."]}


def _component_experience(candidate: dict, job: dict) -> dict:
    weight = WEIGHTS["relevant_experience"]
    role_tokens = job["role_tokens"] or job["tokens"]
    if not job["has_requirements"]:
        return {"key": "relevant_experience", "label": "Relevant experience", "weight": weight, "status": "insufficient_job_data", "points_earned": 0, "points_possible": 0, "matched": [], "missing": [], "notes": ["Job description lacks enough detail to evaluate experience relevance."]}
    if not candidate["has_experience"]:
        # allow resume text as weak fallback only when it contains explicit experience-like evidence
        resume_ev = _evidence_lines(candidate["blobs"]["resume"], role_tokens)
        if not resume_ev:
            return {"key": "relevant_experience", "label": "Relevant experience", "weight": weight, "status": "insufficient_candidate_data", "points_earned": 0, "points_possible": 0, "matched": [], "missing": [], "notes": ["No experience entries found in profile/resume; cannot verify relevant experience."]}
        return {"key": "relevant_experience", "label": "Relevant experience", "weight": weight, "status": "evaluated", "points_earned": round(weight * 0.35, 2), "points_possible": weight, "matched": resume_ev[:2], "missing": [], "notes": ["No dedicated experience section, but resume text contains some role-aligned evidence (low confidence)."]}
    evidence = _evidence_lines(candidate["blobs"]["experience"] + "\n" + candidate["blobs"]["resume"], role_tokens)
    overlap = len(set(_tokens(candidate["blobs"]["experience"])) & role_tokens)
    if not evidence and overlap == 0:
        return {"key": "relevant_experience", "label": "Relevant experience", "weight": weight, "status": "evaluated", "points_earned": 0, "points_possible": weight, "matched": [], "missing": [], "notes": ["Experience was provided but no clear alignment to the role keywords was found."]}
    ratio = min(1.0, (0.55 if evidence else 0.0) + min(0.45, overlap / 6))
    return {"key": "relevant_experience", "label": "Relevant experience", "weight": weight, "status": "evaluated", "points_earned": round(weight * ratio, 2), "points_possible": weight, "matched": evidence, "missing": [], "notes": [f"Found {len(evidence)} experience evidence line(s) aligned to role keywords."]}


def _component_education(candidate: dict, job: dict) -> dict:
    weight = WEIGHTS["education_compatibility"]
    job_text = job["required_text"]
    job_requires_degree = any(tok in job_text for tok in ["bachelor", "master", "degree", "b.tech", "bsc", "computer science", "engineering", "pursuing"])
    if not candidate["has_education"]:
        if job_requires_degree:
            return {"key": "education_compatibility", "label": "Education compatibility", "weight": weight, "status": "insufficient_candidate_data", "points_earned": 0, "points_possible": 0, "matched": [], "missing": [], "notes": ["Job mentions education/degree expectations but candidate education is missing."]}
        return {"key": "education_compatibility", "label": "Education compatibility", "weight": weight, "status": "insufficient_job_data", "points_earned": 0, "points_possible": 0, "matched": [], "missing": [], "notes": ["The job does not state an explicit education requirement; no education score was inferred."]}
    edu = candidate["blobs"]["education"]
    if not job_requires_degree:
        return {"key": "education_compatibility", "label": "Education compatibility", "weight": weight, "status": "insufficient_job_data", "points_earned": 0, "points_possible": 0, "matched": [], "missing": [], "notes": ["The job does not state an explicit education requirement; no education score was inferred."]}
    has_degree = any(tok in edu for tok in DEGREE_TOKENS)
    overlap = len(set(_tokens(edu)) & (job["role_tokens"] or job["tokens"]))
    # job constrains education
    ratio = 0.4 if has_degree else 0.2
    ratio += min(0.6, overlap / 6)
    notes = ["Education present and compared to job education cues."]
    if not has_degree:
        notes.append("Degree/level token not clearly detected; verify manually.")
    return {"key": "education_compatibility", "label": "Education compatibility", "weight": weight, "status": "evaluated", "points_earned": round(weight * min(1.0, ratio), 2), "points_possible": weight, "matched": [candidate["blobs"]["education"][:140]], "missing": [] if has_degree else ["Clear degree/level not detected"], "notes": notes}
def _component_eligibility(candidate: dict, job: dict) -> dict:
    weight = WEIGHTS["internship_eligibility"]
    constraints = job["eligibility_constraints"]
    concerns = []
    if not constraints:
        return {"key": "internship_eligibility", "label": "Internship eligibility / constraints", "weight": weight, "status": "not_stated", "points_earned": 0, "points_possible": 0, "matched": [], "missing": [], "concerns": [], "notes": ["No explicit eligibility constraints were detected; no eligibility points were inferred. Verify the original posting."]}
    for c in constraints:
        concerns.append(f"Job mentions '{c}'; verify this condition against the candidate's confirmed details and the original posting.")
    return {"key": "internship_eligibility", "label": "Internship eligibility / constraints", "weight": weight, "status": "insufficient_candidate_data", "points_earned": 0, "points_possible": 0, "matched": [], "missing": [], "concerns": concerns, "notes": ["Eligibility is not inferred from the saved profile; verify on the original posting."]}


def _component_location_mode(candidate: dict, job: dict) -> dict:
    weight = WEIGHTS["location_work_mode"]
    job_mode = job["work_mode"]
    job_loc = " ".join([job["location"], job["country"]]).strip()
    if job_loc in {"remote", "anywhere", "worldwide", "global"}:
        job_loc = ""
    notes = []
    score_parts = []
    if candidate["preferred_modes"] and job_mode not in ("", "unknown"):
        if job_mode in candidate["preferred_modes"]:
            score_parts.append(1.0); notes.append(f"Work mode '{job_mode}' matches stated candidate preference.")
        else:
            score_parts.append(0.0); notes.append(f"Work mode '{job_mode}' differs from stated candidate preference ({', '.join(sorted(candidate['preferred_modes']))}).")
    if candidate["location_text"] and job_loc:
        cand_loc = candidate["location_text"]
        if any(tok in job_loc for tok in _tokens(cand_loc) if len(tok) > 2) or any(tok in cand_loc for tok in _tokens(job_loc) if len(tok) > 2):
            score_parts.append(1.0); notes.append("Candidate location overlaps with job location.")
        else:
            score_parts.append(0.0); notes.append("Candidate location does not overlap with the stated job location.")
    if not score_parts:
        has_candidate_signal = bool(candidate["location_text"] or candidate["preferred_modes"])
        has_job_signal = bool(job_loc or job_mode not in ("", "unknown"))
        missing_side = "candidate" if has_job_signal and not has_candidate_signal else "job"
        possible = 0
        return {"key": "location_work_mode", "label": "Location & work-mode preferences", "weight": weight, "status": f"insufficient_{missing_side}_data", "points_earned": 0, "points_possible": possible, "matched": [], "missing": [], "notes": ["Candidate preference or comparable job location/work mode is missing; no compatibility points were inferred."]}
    ratio = sum(score_parts) / len(score_parts) if score_parts else 0.5
    return {"key": "location_work_mode", "label": "Location & work-mode preferences", "weight": weight, "status": "evaluated", "points_earned": round(weight * ratio, 2), "points_possible": weight, "matched": [n for n in notes if "matches" in n.lower() or "overlaps" in n.lower()], "missing": [], "notes": notes}
def _confidence(candidate: dict, job: dict, components: list[dict]) -> dict:
    candidate_fields = ["skills", "resume_text", "projects", "experience", "education", "location", "interests"]
    present = sum(1 for f in candidate_fields if _norm(str(candidate.get("_raw", {}).get(f, ""))))
    # _raw is injected later; fallback using collected flags
    if present == 0:
        present = sum([
            1 if candidate.get("has_skills") else 0,
            1 if _norm(candidate["blobs"].get("resume","")) else 0,
            1 if candidate.get("has_projects") else 0,
            1 if candidate.get("has_experience") else 0,
            1 if candidate.get("has_education") else 0,
            1 if candidate.get("has_location_pref") else 0,
            1 if _norm(candidate["blobs"].get("interests","")) else 0,
        ])
    profile_completeness = round(present / len(candidate_fields), 2)
    job_signal = 0
    job_signal += 1 if _norm(job.get("title","")) else 0
    job_signal += 1 if len(_norm(job.get("description",""))) > 40 else 0
    job_signal += 1 if job.get("required") else 0
    job_signal += 1 if job.get("preferred") else 0
    job_signal += 1 if (job.get("location") or job.get("work_mode") not in ("", "unknown")) else 0
    job_completeness = round(job_signal / 5, 2)
    insufficient = [c["label"] for c in components if c["status"].startswith("insufficient_candidate")]
    job_unknown = [c["label"] for c in components if c["status"].startswith("insufficient_job") or c["status"] == "not_stated"]
    overall = round((profile_completeness * 0.6) + (job_completeness * 0.4), 2)
    label = "high" if overall >= 0.75 else "medium" if overall >= 0.45 else "low"
    return {
        "label": label,
        "overall": overall,
        "profile_completeness": profile_completeness,
        "job_completeness": job_completeness,
        "insufficient_candidate_components": insufficient,
        "insufficient_job_components": job_unknown,
    }


def _match_category(score: int, confidence: dict, has_genuine_gaps: bool) -> str:
    if confidence["profile_completeness"] < 0.25:
        return "insufficient_data"
    if score >= 75:
        return "strong_match"
    if score >= 55:
        return "good_match"
    if score >= 35:
        return "partial_match"
    return "weak_match" if has_genuine_gaps or confidence["profile_completeness"] >= 0.25 else "insufficient_data"


def _explanation(score: int, category: str, components: list[dict], confidence: dict, eligibility_concerns: list[str]) -> str:
    points_earned = sum(float(component["points_earned"]) for component in components)
    points_possible = sum(float(component["points_possible"]) for component in components)
    req = next((c for c in components if c["key"] == "required_technical_skills"), None)
    parts = [f"Overall deterministic match score: {score}/100 ({category.replace('_', ' ')})."]
    parts.append(
        f"Score calculation: {points_earned:g} earned of {points_possible:g} assessable weighted points, scaled to 100; "
        "job components without explicit evidence are excluded, while missing candidate evidence earns no points."
    )
    if req:
        if req["status"] == "evaluated":
            parts.append(f"Required skills matched {len(req['matched'])}/{len(req['matched']) + len(req['missing'])}.")
        elif req["status"] == "insufficient_job_data":
            parts.append("Required skills were not explicitly listed by the job; no penalty applied.")
        elif req["status"] == "insufficient_candidate_data":
            parts.append("Candidate skill evidence is missing, so required skills could not be verified.")
    if confidence["insufficient_candidate_components"]:
        parts.append("Missing candidate data limited: " + ", ".join(confidence["insufficient_candidate_components"][:3]) + ".")
    if eligibility_concerns:
        parts.append(f"Eligibility concerns require manual verification ({len(eligibility_concerns)}).")
    parts.append("This score is an explainable estimate, not a guarantee of selection.")
    return " ".join(parts)


def compute_match(profile: dict[str, Any], job: dict[str, Any]) -> dict[str, Any]:
    candidate = _collect_candidate(profile)
    candidate["_raw"] = profile
    jobc = _collect_job(job)
    components = [
        _component_required_skills(candidate, jobc),
        _component_preferred_skills(candidate, jobc),
        _component_projects(candidate, jobc),
        _component_experience(candidate, jobc),
        _component_education(candidate, jobc),
        _component_eligibility(candidate, jobc),
        _component_location_mode(candidate, jobc),
    ]
    total_possible = sum(c["points_possible"] for c in components)
    earned = sum(c["points_earned"] for c in components)
    # normalize over evaluated/possible weight so missing job data doesn't punish candidate
    score = int(round((earned / total_possible) * 100)) if total_possible > 0 else 0
    score = max(0, min(100, score))

    matching_skills = []
    missing_required = []
    missing_preferred = []
    for c in components:
        if c["key"] in ("required_technical_skills", "preferred_skills"):
            for s in c.get("matched", []):
                if s not in matching_skills:
                    matching_skills.append(s)
        if c["key"] == "required_technical_skills":
            missing_required = c.get("missing", [])
        if c["key"] == "preferred_skills":
            missing_preferred = c.get("missing", [])

    relevant_projects = [e for c in components if c["key"] == "relevant_projects" for e in c.get("matched", [])]
    relevant_experience = [e for c in components if c["key"] == "relevant_experience" for e in c.get("matched", [])]
    eligibility_concerns = next((c.get("concerns", []) for c in components if c["key"] == "internship_eligibility"), [])
    confidence = _confidence(candidate, jobc, components)
    has_genuine_gaps = bool(missing_required) or any(c["status"] == "evaluated" and c["points_earned"] == 0 and c["points_possible"] > 0 for c in components)
    category = _match_category(score, confidence, has_genuine_gaps)
    explanation = _explanation(score, category, components, confidence, eligibility_concerns)

    evidence = []
    if matching_skills:
        evidence.append({"type": "skill", "label": "Matched skills", "value": ", ".join(matching_skills[:10]), "source": "candidate_profile_or_resume"})
    for p in relevant_projects[:2]:
        evidence.append({"type": "project", "label": "Relevant project evidence", "value": p, "source": "candidate_projects_or_resume"})
    for e in relevant_experience[:2]:
        evidence.append({"type": "experience", "label": "Relevant experience evidence", "value": e, "source": "candidate_experience_or_resume"})
    if missing_required:
        evidence.append({"type": "gap", "label": "Missing required skills", "value": ", ".join(missing_required[:10]), "source": "job_requirements_vs_candidate"})
    if missing_preferred:
        evidence.append({"type": "gap", "label": "Missing preferred skills", "value": ", ".join(missing_preferred[:10]), "source": "job_preferences_vs_candidate"})
    if eligibility_concerns:
        evidence.append({"type": "eligibility", "label": "Eligibility concern", "value": eligibility_concerns[0], "source": "job_description"})

    return {
        "overall_score": score,
        "match_category": category,
        "score_breakdown": [
            {
                "key": c["key"],
                "label": c["label"],
                "weight": c["weight"],
                "points_earned": c["points_earned"],
                "points_possible": c["points_possible"],
                "status": c["status"],
                "notes": c.get("notes", []),
                "matched": c.get("matched", []),
                "missing": c.get("missing", []),
                "concerns": c.get("concerns", []),
            }
            for c in components
        ],
        "matching_skills": matching_skills,
        "missing_required_skills": missing_required,
        "missing_preferred_skills": missing_preferred,
        "relevant_projects": relevant_projects,
        "relevant_experience": relevant_experience,
        "eligibility_concerns": eligibility_concerns,
        "evidence": evidence,
        "explanation": explanation,
        "confidence": confidence,
        "method": ALGORITHM_VERSION,
        "weights": WEIGHTS,
        "insufficient_data": {
            "candidate": confidence["insufficient_candidate_components"],
            "job": confidence["insufficient_job_components"],
        },
        "ai_used": False,
        "ai_provider": "",
        "ai_model": "",
    }
def _stable_json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def profile_fingerprint(profile: dict[str, Any]) -> str:
    relevant = {
        "name": _norm(profile.get("name","")),
        "location": _norm(profile.get("location","")),
        "education": _norm(profile.get("education","")),
        "skills": _norm(profile.get("skills","")),
        "interests": _norm(profile.get("interests","")),
        "resume_text": _norm(profile.get("resume_text","")),
        "phone": _norm(profile.get("phone","")),
        "links": _norm(profile.get("links","")),
        "projects": _norm(profile.get("projects","")),
        "experience": _norm(profile.get("experience","")),
        "certifications": _norm(profile.get("certifications","")),
    }
    return hashlib.sha256(_stable_json(relevant).encode("utf-8")).hexdigest()


def job_fingerprint(job: dict[str, Any]) -> str:
    relevant = {
        "title": _norm(job.get("title","")),
        "company": _norm(job.get("company","")),
        "location": _norm(job.get("location","")),
        "country": _norm(job.get("country","")),
        "work_mode": _norm(job.get("work_mode","")),
        "description": _norm(job.get("description","")),
        "required_skills": [_norm(str(x)) for x in (job.get("required_skills") or [])],
        "preferred_skills": [_norm(str(x)) for x in (job.get("preferred_skills") or [])],
        "tags": [_norm(str(x)) for x in (job.get("tags") or [])],
        "category": _norm(job.get("category","")),
        "url": _norm(job.get("url","")),
        "source": _norm(job.get("source","")),
    }
    return hashlib.sha256(_stable_json(relevant).encode("utf-8")).hexdigest()


def merge_ai_explanation(base: dict[str, Any], ai: dict[str, Any] | None) -> dict[str, Any]:
    """Merge optional AI explanation into deterministic result.

    AI may only refine explanation/evidence wording and suggest non-scored concerns.
    It MUST NOT change scores, categories, weights, or invent candidate qualifications.
    """
    out = dict(base)
    if not isinstance(ai, dict):
        out["ai_used"] = False
        return out
    _validate_ai_explanation(ai)
    explanation = ai.get("explanation")
    if isinstance(explanation, str) and explanation.strip():
        # Keep deterministic anchor and append AI context.
        out["explanation"] = base["explanation"] + " AI context: " + re.sub(r"\s+", " ", explanation).strip()[:500]
    # AI may annotate but never alter deterministic evidence or eligibility findings.
    ev = ai.get("evidence") or []
    if isinstance(ev, list):
        evidence = list(out.get("evidence") or [])
        for item in ev[:3]:
            if not isinstance(item, dict):
                continue
            label = str(item.get("label") or "AI note").strip()[:80]
            value = str(item.get("value") or "").strip()[:220]
            if not value:
                continue
            evidence.append({"type": "ai_note", "label": label, "value": value, "source": "ai_explanation_non_authoritative"})
        out["evidence"] = evidence[:12]
    out["ai_used"] = True
    return out


def _validate_ai_explanation(data: dict[str, Any]) -> None:
    explanation = data.get("explanation")
    concerns = data.get("eligibility_concerns")
    evidence = data.get("evidence")
    if not isinstance(explanation, str) or len(explanation) > 500:
        raise AIServiceError("AI explanation response did not match the expected schema.")
    if not isinstance(concerns, list) or len(concerns) > 5 or any(not isinstance(item, str) for item in concerns):
        raise AIServiceError("AI explanation response did not match the expected schema.")
    if not isinstance(evidence, list) or len(evidence) > 3 or any(
        not isinstance(item, dict)
        or not isinstance(item.get("label"), str)
        or not isinstance(item.get("value"), str)
        for item in evidence
    ):
        raise AIServiceError("AI explanation response did not match the expected schema.")


AI_MATCH_SYSTEM = """You are assisting an internship matching engine.
Return ONLY JSON. Do not invent candidate qualifications or job requirements.
You may ONLY:
- rewrite explanation clearly based on provided evidence
- suggest eligibility concerns phrased as "Verify..." when evidence is uncertain
- add short non-authoritative evidence notes
You MUST NOT change scores, categories, weights, matched/missing skills, or claim facts not present.
Schema:
{
  "explanation": "string",
  "eligibility_concerns": ["string"],
  "evidence": [{"label":"string","value":"string"}]
}"""


async def maybe_enhance_with_ai(base: dict[str, Any], *, profile: dict[str, Any], job: dict[str, Any]) -> dict[str, Any]:
    """Best-effort AI explanation enhancement. Never fabricates scores; fails open to deterministic."""
    settings = get_settings()
    # Only attempt if some provider is configured; chat_json_with_meta will enforce free-only.
    has_any_key = any([
        bool(settings.gemini_api_key),
        bool(settings.openrouter_api_key and settings.openrouter_enabled),
        bool(settings.nvidia_api_key and settings.nvidia_enabled and settings.nvidia_free_tier_confirmed),
        bool(settings.ollama_enabled),
        bool(settings.litellm_enabled and settings.litellm_master_key),
    ])
    if not has_any_key:
        out = dict(base)
        out["ai_used"] = False
        out["ai_status"] = "not_configured"
        out["ai_note"] = "Deterministic score shown. No free AI provider configured for explanation enhancement."
        return out

    # Provide only verified/available evidence to model.
    payload = {
        "deterministic_result": {
            "overall_score": base["overall_score"],
            "match_category": base["match_category"],
            "matching_skills": base["matching_skills"],
            "missing_required_skills": base["missing_required_skills"],
            "missing_preferred_skills": base["missing_preferred_skills"],
            "relevant_projects": base["relevant_projects"][:3],
            "relevant_experience": base["relevant_experience"][:3],
            "eligibility_concerns": base["eligibility_concerns"],
            "confidence": base["confidence"],
            "score_breakdown": base["score_breakdown"],
        },
        "candidate_evidence": {
            "skills": profile.get("skills",""),
            "education": profile.get("education",""),
            "projects": profile.get("projects",""),
            "experience": profile.get("experience",""),
            "certifications": profile.get("certifications",""),
            "location_preference": profile.get("location",""),
            "interests": profile.get("interests",""),
            "resume_excerpt": (profile.get("resume_text","") or "")[:2000],
        },
        "job_evidence": {
            "title": job.get("title",""),
            "company": job.get("company",""),
            "location": job.get("location",""),
            "work_mode": job.get("work_mode",""),
            "required_skills": job.get("required_skills",[]),
            "tags": job.get("tags",[]),
            "description_excerpt": (job.get("description","") or "")[:2500],
        },
        "instruction": "Do not invent facts. Keep explanation grounded in evidence above.",
    }
    try:
        result = await chat_json_with_meta(
            AI_MATCH_SYSTEM,
            json.dumps(payload, ensure_ascii=False),
            task="job_candidate_matching",
            validator=_validate_ai_explanation,
        )
        if not isinstance(result.data, dict):
            raise AIServiceError("AI explanation response did not match the expected schema.")
        merged = merge_ai_explanation(base, result.data)
        merged["ai_provider"] = result.provider
        merged["ai_model"] = result.model_used
        merged["ai_status"] = "used"
        return merged
    except AIServiceError as e:
        out = dict(base)
        out["ai_used"] = False
        out["ai_status"] = "unavailable"
        out["ai_note"] = f"Deterministic score shown. AI explanation unavailable: {str(e)[:180]}"
        return out
    except Exception as e:
        out = dict(base)
        out["ai_used"] = False
        out["ai_status"] = "unavailable"
        out["ai_note"] = f"Deterministic score shown. AI explanation unavailable ({type(e).__name__})."
        return out
