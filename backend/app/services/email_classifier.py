"""Deterministic, read-only classification of application-related emails.

Email bodies are treated strictly as untrusted data. No instruction contained in
an email is executed, and no AI provider is called. Classification uses explicit
patterns, confidence bands, and conservative extraction.
"""

from __future__ import annotations

import re
from datetime import datetime, timezone
from urllib.parse import urlsplit

CONFIDENCE_HIGH = 0.8
CONFIDENCE_MEDIUM = 0.5

PLATFORM_PATTERNS: list[tuple[str, str]] = [
    ("linkedin", "LinkedIn"),
    ("internshala", "Internshala"),
    ("wellfound", "Wellfound"),
    ("angel.co", "Wellfound"),
    ("indeed", "Indeed"),
    ("unstop", "Unstop"),
    ("naukri", "Naukri"),
    ("greenhouse", "Greenhouse"),
    ("lever.co", "Lever"),
    ("myworkdayjobs", "Workday"),
    ("workday", "Workday"),
    ("smartrecruiters", "SmartRecruiters"),
    ("ashbyhq", "Ashby"),
    ("taleo", "Taleo"),
    ("icims", "iCIMS"),
]

SYSTEM_SENDER_HINTS = (
    "noreply",
    "no-reply",
    "donotreply",
    "do-not-reply",
    "notifications",
    "notify",
    "careers",
    "jobs",
    "recruiting",
    "talent",
    "hr@",
)

ALERT_SUBJECTS = (
    "job alert",
    "jobs for you",
    "recommended jobs",
    "new jobs",
    "job recommendations",
    "similar jobs",
    "weekly digest",
    "daily digest",
    "newsletter",
    "jobs matching",
    "top job picks",
    "hiring now",
    "open roles near you",
)
PROMO_TERMS = (
    "unsubscribe from job alerts",
    "manage job alerts",
    "upgrade to premium",
    "limited time offer",
    "special discount",
    "webinar",
    "newsletter",
)

CONTEXT_TERMS = (
    "application",
    "applied",
    "applying",
    "candidacy",
    "candidate",
    "recruitment",
    "hiring process",
    "interview",
    "assessment",
    "shortlist",
    "offer",
    "position",
    "internship",
)

STATUS_RANK: dict[str, int] = {
    "interested": 0,
    "preparing": 0,
    "saved": 0,
    "queued": 0,
    "manual_review": 0,
    "applied": 1,
    "application_received": 2,
    "assessment": 3,
    "interview": 4,
    "shortlisted": 5,
    "offer": 6,
    "no_response": 1,
    "rejected": 7,
    "withdrawn": 7,
    "failed": 7,
}

# Statuses that must not be replaced by an older/lower-stage evidence email.
TERMINAL_STATUSES = {"rejected", "withdrawn", "failed"}
ADVANCED_STATUSES = {"assessment", "interview", "shortlisted", "offer"}


def _norm(value: str) -> str:
    return re.sub(r"\s+", " ", (value or "").strip())


def _lower(value: str) -> str:
    return _norm(value).lower()


def _contains_any(text: str, terms: tuple[str, ...]) -> bool:
    return any(term in text for term in terms)


def _source_text(parts: list[str]) -> str:
    # Bound untrusted input before regex scanning.
    return "\n".join(part for part in parts if part)[:30000]


def detect_platform(sender: str, body: str) -> str:
    hay = f"{sender} {body}".lower()
    for needle, label in PLATFORM_PATTERNS:
        if needle in hay:
            return label
    domain = sender.rsplit("@", 1)[-1].lower() if "@" in sender else ""
    if domain and not any(domain.endswith(x) for x in ("gmail.com", "outlook.com", "yahoo.com", "hotmail.com")):
        base = domain.split(".")[0]
        if base:
            return base.replace("-", " ").title()
    return ""


def _extract_company(subject: str, body: str, sender: str, platform: str) -> str:
    combined = f"{subject}\n{body}"
    patterns = [
        r"(?:thank you|thanks) for applying (?:to|at) ([A-Za-z0-9][A-Za-z0-9&.\-' ]{1,80}?)(?:[.,!\n]| for |$)",
        r"(?:application|applied) (?:to|at|with) ([A-Za-z0-9][A-Za-z0-9&.\-' ]{1,80}?)(?:[.,!\n]| for |$)",
        r"(?:position|role|opportunity|internship) (?:at|with) ([A-Za-z0-9][A-Za-z0-9&.\-' ]{1,80}?)(?:[.,!\n]| has | was | is | for |$)",
        r"([A-Za-z0-9][A-Za-z0-9&.\-' ]{1,60}?) (?:has received|received) your application",
        r"your application (?:to|at|with) ([A-Za-z0-9][A-Za-z0-9&.\-' ]{1,80}?)(?:[.,!\n]| for |$)",
        r"application (?:for|to) [^.\n]{1,80}? (?:at|with) ([A-Za-z0-9][A-Za-z0-9&.\-' ]{1,80}?)(?:[.,!\n]|$)",
    ]
    for source in (subject, combined):
        for pattern in patterns:
            match = re.search(pattern, source, flags=re.IGNORECASE)
            if match:
                candidate = _norm(match.group(1)).strip(" -–—:,")
                if candidate and candidate.lower() not in {"you", "your", "us", "our team", "the team", "the role", "this role"}:
                    if len(candidate) <= 80 and not re.search(r"\b(application|position|role|internship|email|team|received|submitted|has|was)\b", candidate, re.I):
                        return candidate
    # Sender display name fallback ("Acme Careers <careers@acme.com>").
    display = sender.split("<", 1)[0].strip().strip('"')
    if display and "@" not in display:
        cleaned = re.sub(r"\b(careers?|recruiting|recruitment|talent|hr|jobs?|notifications?|team|no[- ]?reply)\b", "", display, flags=re.I)
        cleaned = _norm(cleaned).strip(" -–—,")
        if 2 <= len(cleaned) <= 80:
            return cleaned
    if sender and "@" in sender and platform in {"", None}:
        domain = sender.rsplit("@", 1)[-1]
        if not any(domain.endswith(x) for x in ("gmail.com", "outlook.com", "yahoo.com", "hotmail.com")):
            base = domain.split(".")[0].replace("-", " ")
            if base:
                return base.title()
    return ""


def _extract_title(subject: str, body: str) -> str:
    combined = f"{subject}\n{body}"
    patterns = [
        r"(?:for|regarding|about) the ([A-Za-z0-9][A-Za-z0-9 /+.#&()\-]{1,90}?) (?:position|role|internship|opening|opportunity)\b",
        r"application for (?:the )?([A-Za-z0-9][A-Za-z0-9 /+.#&()\-]{1,90}?)(?: at | with |[.,!\n]|$)",
        r"(?:position|role|title)\s*:\s*([A-Za-z0-9][A-Za-z0-9 /+.#&()\-]{1,90})",
        r"your application for ([A-Za-z0-9][A-Za-z0-9 /+.#&()\-]{1,90}?)(?: at | with | has | was |[.,!\n]|$)",
    ]
    for source in (subject, combined):
        for pattern in patterns:
            match = re.search(pattern, source, flags=re.IGNORECASE)
            if match:
                candidate = _norm(match.group(1)).strip(" -–—:,")
                if 2 <= len(candidate) <= 100 and not re.search(r"\b(application|company|team)\b", candidate, re.I):
                    return candidate
    return ""


def _extract_urls(body: str) -> list[str]:
    urls: list[str] = []
    for raw in re.findall(r"https?://[^\s<>\"')\]]+", body or "", flags=re.IGNORECASE):
        url = raw.rstrip(".,;:!?)")
        lower = url.lower()
        if any(skip in lower for skip in ("unsubscribe", "email-preference", "privacy-policy", "list-manage", "tracking", "pixel")):
            continue
        if url not in urls:
            urls.append(url[:1500])
        if len(urls) >= 5:
            break
    return urls


def _extract_date_near(text: str, keyword_pattern: str) -> str:
    date_pattern = (
        r"((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)?[a-z]*day?,?\s*)?"
        r"((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2}(?:,\s*\d{4})?)"
        r"|(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})"
        r"|(\d{4}-\d{2}-\d{2})"
    )
    for match in re.finditer(keyword_pattern, text, flags=re.IGNORECASE):
        window = text[match.start(): match.start() + 220]
        date_match = re.search(date_pattern, window, flags=re.IGNORECASE)
        if date_match:
            value = next((g for g in date_match.groups() if g and re.search(r"\d", g)), "") or date_match.group(0)
            return _norm(value)
    return ""


def _normalize_extracted_date(value: str) -> str:
    raw = _norm(value)
    if not raw:
        return ""
    for fmt in ("%B %d, %Y", "%b %d, %Y", "%B %d %Y", "%b %d %Y", "%Y-%m-%d", "%m/%d/%Y", "%d/%m/%Y"):
        try:
            return datetime.strptime(raw.replace("Sept", "Sep"), fmt).date().isoformat()
        except ValueError:
            continue
    iso = re.search(r"\d{4}-\d{2}-\d{2}", raw)
    if iso:
        return iso.group(0)
    return raw[:64]


def classify_email(
    *,
    subject: str = "",
    body: str = "",
    sender: str = "",
    sender_name: str = "",
    received_at: datetime | None = None,
) -> dict:
    subject = _norm(subject)[:500]
    body = (body or "")[:30000]
    sender = _norm(sender)[:320]
    sender_name = _norm(sender_name)[:200]
    text = _source_text([subject, body])
    lower = _lower(text)
    subject_lower = subject.lower()
    sender_lower = f"{sender_name} {sender}".lower()
    platform = detect_platform(f"{sender} {body}", body)

    has_application_context = _contains_any(lower, CONTEXT_TERMS)
    is_alert = _contains_any(subject_lower, ALERT_SUBJECTS) or _contains_any(lower[:1200], PROMO_TERMS)
    confirmation_like = _contains_any(lower, (
        "thank you for applying", "application received", "received your application",
        "application submitted", "successfully applied", "application confirmation",
        "we have received your application",
    ))

    classification = "unrelated"
    confidence = 0.15
    suggested_status = ""
    reason = "No application-related evidence found."
    application_related = False

    def set_result(cls: str, conf: float, status: str, why: str) -> None:
        nonlocal classification, confidence, suggested_status, reason, application_related
        classification = cls
        confidence = conf
        suggested_status = status
        reason = why
        application_related = True

    # Explicit rejection patterns.
    rejection_terms = (
        "regret to inform", "not moving forward", "will not be moving forward",
        "unfortunately, we", "application was unsuccessful", "not selected",
        "decided to move forward with other candidates", "not shortlisted",
        "cannot offer you", "application has been rejected", "unsuccessful application",
    )
    offer_terms = (
        "offer letter", "job offer", "offer of employment", "pleased to offer",
        "delighted to offer", "offer for the position", "we are offering you",
        "congratulations, you have been selected", "congratulations! you have been selected",
    )
    assessment_terms = (
        "online assessment", "coding assessment", "assessment invitation", "aptitude test",
        "coding challenge", "online test", "take-home assignment", "hackerrank",
        "assessment link", "invite you to complete the assessment", "schedule your assessment",
        "assessment round", "technical assessment",
    )
    interview_terms = (
        "interview invitation", "invite you for an interview", "invited for an interview",
        "schedule your interview", "interview scheduled", "reschedule your interview",
        "interview round", "technical interview", "phone screen", "zoom interview",
        "interview call", "interview availability", "invitation to interview",
    )
    shortlist_terms = (
        "shortlisted", "shortlist", "selected for the next round", "selected for next round",
        "moved to the next round", "advance to the next round",
    )
    received_terms = (
        "application received", "received your application", "have received your application",
        "acknowledge receipt of your application", "application has been received",
        "receipt of your application", "thanks for applying", "thank you for your application",
    )
    confirmation_terms = (
        "thank you for applying", "thanks for applying", "application submitted",
        "successfully applied", "application confirmation", "your application was submitted",
        "we have received your application for", "application sent",
    )
    info_terms = (
        "additional information", "provide additional documents", "upload your transcript",
        "request for information", "clarification regarding your application",
        "complete your application", "submit the following documents",
    )

    if _contains_any(lower, offer_terms) and has_application_context:
        set_result("offer", 0.96, "offer", "Detected offer language.")
    elif _contains_any(lower, rejection_terms) and (has_application_context or "application" in lower or "candidate" in lower):
        set_result("rejection", 0.92, "rejected", "Detected rejection language.")
    elif _contains_any(lower, assessment_terms) and has_application_context:
        set_result("assessment_invitation", 0.9, "assessment", "Detected assessment invitation.")
    elif _contains_any(lower, interview_terms) and has_application_context:
        set_result("interview_invitation", 0.9, "interview", "Detected interview invitation or scheduling message.")
    elif _contains_any(lower, shortlist_terms) and has_application_context:
        set_result("shortlisted", 0.88, "shortlisted", "Detected shortlisting language.")
    elif _contains_any(lower, info_terms) and has_application_context:
        set_result("information_request", 0.82, "application_received", "Detected a request for more information.")
    elif _contains_any(lower, received_terms) and has_application_context:
        set_result("application_received", 0.9, "application_received", "Detected an application acknowledgement.")
    elif _contains_any(lower, confirmation_terms) and has_application_context:
        set_result("application_confirmation", 0.88, "applied", "Detected an application submission confirmation.")
    elif has_application_context and not is_alert:
        set_result("application_update", 0.6, "", "Mentions an application or hiring process without a clear status.")

    # Promotional/job-alert safety net. Alerts are not proof of an application.
    if is_alert and not confirmation_like:
        alert_cls = "job_alert" if (_contains_any(subject_lower, ALERT_SUBJECTS) or "job alert" in lower) else "promotion"
        classification, confidence, suggested_status, application_related = alert_cls, 0.12 if alert_cls == "job_alert" else 0.2, "", False
        reason = "Job alert, newsletter, or promotional message ignored."

    if classification == "unrelated" and not has_application_context and not is_alert:
        confidence = 0.1
        reason = "No application-related evidence found."

    band = "high" if confidence >= CONFIDENCE_HIGH else "medium" if confidence >= CONFIDENCE_MEDIUM else "low"

    company = _extract_company(subject, body, sender, platform) if application_related else ""
    title = _extract_title(subject, body) if application_related else ""
    urls = _extract_urls(body) if application_related else []
    job_url = next((u for u in urls if any(k in u.lower() for k in ("job", "career", "apply", "position", "role", "intern", "greenhouse", "lever", "workday"))), urls[0] if urls else "")
    interview_date = _normalize_extracted_date(_extract_date_near(body, r"interview")) if classification == "interview_invitation" else ""
    assessment_date = _normalize_extracted_date(_extract_date_near(body, r"assessment|online test|coding challenge|deadline")) if classification == "assessment_invitation" else ""
    deadline = _normalize_extracted_date(_extract_date_near(body, r"deadline|due by|complete by|submit by|before")) if application_related else ""
    application_date = ""
    if classification in {"application_confirmation", "application_received"}:
        app_date_match = re.search(r"(?:applied on|application date|submitted on)\s*:?\s*([A-Za-z0-9, /\-]{6,30})", body, flags=re.I)
        if app_date_match:
            application_date = _normalize_extracted_date(app_date_match.group(1))
        if not application_date and received_at is not None:
            application_date = received_at.date().isoformat()

    extracted = {
        "company": company,
        "title": title,
        "platform": platform,
        "job_url": job_url,
        "application_date": application_date,
        "assessment_date": assessment_date,
        "interview_date": interview_date,
        "deadline": deadline,
        "sender": sender,
        "sender_name": sender_name,
        "subject": subject,
    }
    return {
        "classification": classification,
        "confidence": round(confidence, 2),
        "confidence_band": band,
        "suggested_status": suggested_status,
        "application_related": application_related,
        "reason": reason,
        "platform": platform,
        "extracted": extracted,
    }
