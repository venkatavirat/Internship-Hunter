from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field


class AIUsageSummary(BaseModel):
    prompt_tokens: int = 0
    completion_tokens: int = 0
    total_tokens: int = 0
    estimated_cost_inr: float = 0.0


class HealthResponse(BaseModel):
    status: str
    app: str
    env: str
    ai_configured: bool
    ai_mode: str
    ai_provider_mode: str
    litellm_enabled: bool
    ai_status: str = "none"
    ai_verified: bool = False
    primary_provider: str = "none"


class ProfileIn(BaseModel):
    name: str = Field(default="", max_length=200)
    email: str = Field(default="", max_length=200)
    location: str = Field(default="", max_length=200)
    education: str = Field(default="", max_length=4000)
    skills: str = Field(default="", max_length=4000)
    interests: str = Field(default="", max_length=4000)
    resume_text: str = Field(default="", max_length=50000)
    phone: str = Field(default="", max_length=100)
    links: str = Field(default="", max_length=2000)
    projects: str = Field(default="", max_length=8000)
    experience: str = Field(default="", max_length=8000)
    certifications: str = Field(default="", max_length=4000)


class ProfileOut(ProfileIn):
    id: int
    updated_at: datetime | None = None
    model_config = {"from_attributes": True}


class ResumeStructured(BaseModel):
    name: str = ""
    email: str = ""
    phone: str = ""
    location: str = ""
    links: list[str] = Field(default_factory=list)
    skills: list[str] = Field(default_factory=list)
    education: list[str] = Field(default_factory=list)
    projects: list[str] = Field(default_factory=list)
    experience: list[str] = Field(default_factory=list)
    certifications: list[str] = Field(default_factory=list)
    raw_sections: dict[str, str] = Field(default_factory=dict)
    warnings: list[str] = Field(default_factory=list)


class ResumeExtractResponse(BaseModel):
    filename: str
    characters: int
    text: str
    structured: ResumeStructured = Field(default_factory=ResumeStructured)
    extraction_method: str = "heuristic"
    content_type: str = ""


class ResumeVersionCreate(BaseModel):
    kind: str = Field(default="uploaded", max_length=50)
    label: str = Field(default="", max_length=300)
    source_filename: str = Field(default="", max_length=300)
    resume_text: str = Field(min_length=1, max_length=50000)
    structured: dict[str, Any] = Field(default_factory=dict)
    target_role: str = Field(default="", max_length=200)
    job_description: str = Field(default="", max_length=30000)
    tailored_summary: str = Field(default="", max_length=10000)
    suggested_bullets: list[str] = Field(default_factory=list)
    keywords_to_add: list[str] = Field(default_factory=list)
    formatting_tips: list[str] = Field(default_factory=list)
    model_used: str = Field(default="", max_length=200)
    caution: str = Field(default="", max_length=500)


class ResumeVersionOut(ResumeVersionCreate):
    id: int
    profile_id: int
    created_at: datetime | None = None
    model_config = {"from_attributes": True}


class ResumeCompareResponse(BaseModel):
    left_id: int
    right_id: int
    left_label: str = ""
    right_label: str = ""
    added_lines: list[str] = Field(default_factory=list)
    removed_lines: list[str] = Field(default_factory=list)
    unchanged_preview: list[str] = Field(default_factory=list)
    summary_changed: bool = False
    skills_added: list[str] = Field(default_factory=list)
    skills_removed: list[str] = Field(default_factory=list)
    added_bullets: list[str] = Field(default_factory=list)
    removed_bullets: list[str] = Field(default_factory=list)


class JobOut(BaseModel):
    source: str
    title: str
    company: str = ""
    location: str = ""
    country: str = ""
    work_mode: str = "unknown"
    url: str = ""
    application_url: str = ""
    description: str = ""
    tags: list[str] = Field(default_factory=list)
    required_skills: list[str] = Field(default_factory=list)
    salary_text: str = ""
    posted_at: str = ""
    discovered_at: str = ""
    last_seen_at: str = ""
    job_type: str = "internship"
    category: str = "internship"
    id: str = ""
    db_id: int | None = None
    is_expired: bool = False
    freshness: Literal["freshly_fetched", "previously_stored", "expired"] = "previously_stored"


class JobSourceStatusOut(BaseModel):
    source: str
    status: Literal["available", "partial", "unavailable", "cached", "not_requested", "unknown"] = "unknown"
    result_count: int = 0
    checked_at: str = ""
    warning: str = ""


class JobSearchResponse(BaseModel):
    query: str
    count: int
    results: list[JobOut]
    warnings: list[str] = Field(default_factory=list)
    total: int = 0
    page: int = 1
    limit: int = 20
    page_size: int = 20
    filters_applied: dict[str, Any] = Field(default_factory=dict)
    source_statuses: list[JobSourceStatusOut] = Field(default_factory=list)
    provider_used: str = ""
    usage: AIUsageSummary = Field(default_factory=AIUsageSummary)
    warning: str = ""


class SavedSearchIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    query: str = Field(default="", max_length=100)
    filters: dict[str, Any] = Field(default_factory=dict)


class SavedSearchOut(BaseModel):
    id: int
    name: str
    query: str
    filters: dict[str, Any] = Field(default_factory=dict)
    created_at: datetime
    updated_at: datetime


class JDAnalysis(BaseModel):
    role_title: str = ""
    seniority: str = "unknown"
    required_skills: list[str] = Field(default_factory=list)
    preferred_skills: list[str] = Field(default_factory=list)
    responsibilities: list[str] = Field(default_factory=list)
    keywords: list[str] = Field(default_factory=list)
    summary: str = ""


class SkillGapItem(BaseModel):
    skill: str
    status: Literal["matched", "missing", "partial"] = "missing"
    suggestion: str = ""


class SuitabilityResult(BaseModel):
    score: int = Field(ge=0, le=100)
    verdict: str = ""
    strengths: list[str] = Field(default_factory=list)
    gaps: list[str] = Field(default_factory=list)
    recommendations: list[str] = Field(default_factory=list)
    skill_gap_analysis: list[SkillGapItem] = Field(default_factory=list)


class AnalyzeRequest(BaseModel):
    job_description: str = Field(min_length=20, max_length=30000)
    resume_text: str = Field(default="", max_length=50000)
    skills: str = Field(default="", max_length=4000)
    interests: str = Field(default="", max_length=4000)


class AnalyzeResponse(BaseModel):
    analysis: JDAnalysis
    suitability: SuitabilityResult
    analysis_mode: Literal["ai", "deterministic"] = "ai"
    ai_used: bool = True
    confidence_label: str = ""
    score_breakdown: list["JobMatchComponentOut"] = Field(default_factory=list)
    relevant_projects: list[str] = Field(default_factory=list)
    relevant_experience: list[str] = Field(default_factory=list)
    eligibility_concerns: list[str] = Field(default_factory=list)
    model_used: str = ""
    provider_used: str = ""
    usage: AIUsageSummary = Field(default_factory=AIUsageSummary)
    warning: str = ""


class ResumeAssistRequest(BaseModel):
    job_description: str = Field(min_length=20, max_length=30000)
    resume_text: str = Field(min_length=20, max_length=50000)
    target_role: str = Field(default="", max_length=200)


class ResumeDownloadRequest(BaseModel):
    job_description: str = Field(default="", max_length=30000)
    target_role: str = Field(default="", max_length=200)


class ResumeAssistResponse(BaseModel):
    tailored_summary: str = ""
    suggested_bullets: list[str] = Field(default_factory=list)
    keywords_to_add: list[str] = Field(default_factory=list)
    formatting_tips: list[str] = Field(default_factory=list)
    analysis_mode: Literal["ai", "deterministic"] = "ai"
    ai_used: bool = True
    model_used: str = ""
    provider_used: str = ""
    usage: AIUsageSummary = Field(default_factory=AIUsageSummary)
    caution: str = "Review every suggestion. Do not add claims you cannot defend."
    warning: str = ""


class ResumePreviewSection(BaseModel):
    title: str
    content: str


class ResumePreviewResponse(BaseModel):
    name: str = ""
    email: str = ""
    phone: str = ""
    location: str = ""
    target_role: str = ""
    sections: list[ResumePreviewSection] = Field(default_factory=list)
    note: str = "Preview reflects saved profile information only."


class CoverLetterRequest(BaseModel):
    job_description: str = Field(min_length=20, max_length=20000)
    resume_text: str = Field(min_length=20, max_length=50000)
    company: str = Field(default="", max_length=200)
    role_title: str = Field(default="", max_length=200)
    tone: str = Field(default="professional", max_length=40)


class CoverLetterResponse(BaseModel):
    subject: str = ""
    greeting: str = ""
    body_paragraphs: list[str] = Field(default_factory=list)
    closing: str = ""
    signature: str = ""
    model_used: str = ""
    provider_used: str = ""
    usage: AIUsageSummary = Field(default_factory=AIUsageSummary)
    caution: str = "Review before sending. Do not add claims you cannot defend."
    warning: str = ""


class OutreachRequest(BaseModel):
    channel: Literal["email", "linkedin_dm", "referral_ask"] = "email"
    job_description: str = Field(default="", max_length=20000)
    resume_text: str = Field(min_length=20, max_length=50000)
    recipient_name: str = Field(default="", max_length=120)
    company: str = Field(default="", max_length=200)
    role_title: str = Field(default="", max_length=200)
    tone: str = Field(default="professional", max_length=40)


class OutreachResponse(BaseModel):
    channel: str
    subject: str = ""
    message: str = ""
    follow_up: str = ""
    model_used: str = ""
    provider_used: str = ""
    usage: AIUsageSummary = Field(default_factory=AIUsageSummary)
    caution: str = "Personalize before sending. Do not misrepresent your background."
    warning: str = ""


ApplicationStatus = Literal[
    "interested",
    "preparing",
    "applied",
    "application_received",
    "assessment",
    "interview",
    "shortlisted",
    "offer",
    "rejected",
    "withdrawn",
    "no_response",
    "saved",
    "queued",
    "manual_review",
    "failed",
]


class ApplicationIn(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    company: str = Field(default="", max_length=300)
    location: str = Field(default="", max_length=200)
    url: str = Field(default="", max_length=2000)
    status: ApplicationStatus = "interested"
    notes: str = Field(default="", max_length=10000)
    origin: str = Field(default="", max_length=30)
    source: str = Field(default="", max_length=100)
    job_id: str = Field(default="", max_length=200)
    job_description: str = Field(default="", max_length=30000)
    match_score: int | None = Field(default=None, ge=0, le=100)
    applied_date: str = Field(default="", max_length=32)
    deadline_date: str = Field(default="", max_length=32)
    follow_up_date: str = Field(default="", max_length=32)
    employment_type: str = Field(default="", max_length=80)
    salary_text: str = Field(default="", max_length=300)
    resume_used: str = Field(default="", max_length=300)
    cover_letter: str = Field(default="", max_length=30000)
    recruiter_name: str = Field(default="", max_length=200)
    recruiter_email: str = Field(default="", max_length=200)
    next_action: str = Field(default="", max_length=500)
    interview_date: str = Field(default="", max_length=64)
    assessment_deadline: str = Field(default="", max_length=64)
    follow_up_done: bool = False


class ApplicationPatch(BaseModel):
    status: ApplicationStatus | None = None
    notes: str | None = Field(default=None, max_length=10000)
    match_score: int | None = Field(default=None, ge=0, le=100)
    applied_date: str | None = Field(default=None, max_length=32)
    deadline_date: str | None = Field(default=None, max_length=32)
    follow_up_date: str | None = Field(default=None, max_length=32)
    next_action: str | None = Field(default=None, max_length=500)
    follow_up_done: bool | None = None


class ApplicationUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=300)
    company: str | None = Field(default=None, max_length=300)
    location: str | None = Field(default=None, max_length=200)
    url: str | None = Field(default=None, max_length=2000)
    status: ApplicationStatus | None = None
    notes: str | None = Field(default=None, max_length=10000)
    origin: str | None = Field(default=None, max_length=30)
    source: str | None = Field(default=None, max_length=100)
    job_id: str | None = Field(default=None, max_length=200)
    job_description: str | None = Field(default=None, max_length=30000)
    match_score: int | None = Field(default=None, ge=0, le=100)
    applied_date: str | None = Field(default=None, max_length=32)
    deadline_date: str | None = Field(default=None, max_length=32)
    follow_up_date: str | None = Field(default=None, max_length=32)
    employment_type: str | None = Field(default=None, max_length=80)
    salary_text: str | None = Field(default=None, max_length=300)
    resume_used: str | None = Field(default=None, max_length=300)
    cover_letter: str | None = Field(default=None, max_length=30000)
    recruiter_name: str | None = Field(default=None, max_length=200)
    recruiter_email: str | None = Field(default=None, max_length=200)
    next_action: str | None = Field(default=None, max_length=500)
    interview_date: str | None = Field(default=None, max_length=64)
    assessment_deadline: str | None = Field(default=None, max_length=64)
    follow_up_done: bool | None = None


class ApplicationOut(ApplicationIn):
    id: int
    created_at: datetime | None = None
    updated_at: datetime | None = None
    worker_note: str = ""
    duplicate_existing: bool = False
    model_config = {"from_attributes": True}


class ApplicationStatsOut(BaseModel):
    total: int = 0
    active: int = 0
    interested: int = 0
    preparing: int = 0
    applied: int = 0
    application_received: int = 0
    assessment: int = 0
    interviews: int = 0
    shortlisted: int = 0
    offers: int = 0
    rejected: int = 0
    withdrawn: int = 0
    no_response: int = 0
    submitted_total: int = 0
    responded_total: int = 0
    response_rate: float = 0.0
    applied_this_week: int = 0
    applied_this_month: int = 0
    pending_responses: int = 0
    interview_conversion_rate: float = 0.0
    offer_conversion_rate: float = 0.0
    upcoming_follow_ups: int = 0
    overdue_follow_ups: int = 0


class ApplicationEventOut(BaseModel):
    id: int
    application_id: int
    event_type: str
    previous_status: str = ""
    new_status: str = ""
    source: str = "manual"
    email_message_id: int | None = None
    note: str = ""
    occurred_at: datetime | None = None
    created_at: datetime | None = None
    model_config = {"from_attributes": True}


class ApplicationDetailOut(ApplicationOut):
    history: list[ApplicationEventOut] = Field(default_factory=list)
    linked_emails: list[dict[str, Any]] = Field(default_factory=list)


class CSVImportRowResult(BaseModel):
    row_number: int
    valid: bool = True
    action: Literal["create", "update_existing", "skip_duplicate", "error"] = "create"
    errors: list[str] = Field(default_factory=list)
    duplicate_existing: bool = False
    existing_application_id: int | None = None
    data: dict[str, Any] = Field(default_factory=dict)


class CSVImportResponse(BaseModel):
    dry_run: bool = True
    total_rows: int = 0
    valid_rows: int = 0
    created: int = 0
    updated: int = 0
    skipped_duplicates: int = 0
    error_rows: int = 0
    rows: list[CSVImportRowResult] = Field(default_factory=list)
    errors: list[str] = Field(default_factory=list)


class EmailProviderInfo(BaseModel):
    provider: str
    label: str
    configured: bool = False
    encryption_ready: bool = False
    scopes: list[str] = Field(default_factory=list)
    permissions_explanation: str = ""
    read_only: bool = True
    setup_hint: str = ""


class EmailConnectOut(BaseModel):
    provider: str
    authorization_url: str
    state: str = ""
    redirect_uri: str = ""
    scopes: list[str] = Field(default_factory=list)
    permissions_explanation: str = ""


class EmailAccountOut(BaseModel):
    id: int
    provider: str
    email_address: str = ""
    status: str = "connected"
    scopes: str = ""
    connected_at: datetime | None = None
    last_sync_at: datetime | None = None
    last_attempt_at: datetime | None = None
    last_error: str = ""
    token_expires_at: datetime | None = None
    sync_cursor_present: bool = False
    model_config = {"from_attributes": True}


class EmailMessageOut(BaseModel):
    id: int
    account_id: int
    provider: str = ""
    sender: str = ""
    sender_name: str = ""
    subject: str = ""
    received_at: datetime | None = None
    snippet: str = ""
    platform: str = ""
    classification: str = "unrelated"
    confidence: float = 0.0
    confidence_band: str = "low"
    status: str = "ignored"
    reason: str = ""
    extracted: dict[str, Any] = Field(default_factory=dict)
    application_id: int | None = None
    duplicate_of_id: int | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None


class EmailMessageActionIn(BaseModel):
    action: Literal["accept", "dismiss", "reassign"]
    application_id: int | None = None
    apply_status: bool = True
    override_classification: str | None = Field(default=None, max_length=80)
    override_status: ApplicationStatus | None = None
    note: str = Field(default="", max_length=1000)


class EmailSyncRunOut(BaseModel):
    id: int
    account_id: int | None = None
    kind: str = "manual"
    status: str = "running"
    fetched: int = 0
    processed: int = 0
    created_apps: int = 0
    updated_apps: int = 0
    review_items: int = 0
    duplicates: int = 0
    ignored: int = 0
    failed: int = 0
    message: str = ""
    created_at: datetime | None = None
    finished_at: datetime | None = None
    model_config = {"from_attributes": True}


class EmailSyncResultOut(BaseModel):
    run: EmailSyncRunOut
    account: EmailAccountOut | None = None
    needs_review_count: int = 0


class EmailSyncSettingsIn(BaseModel):
    enabled: bool = False
    frequency: Literal["manual", "every_6h", "every_12h", "daily", "weekly"] = "every_6h"


class EmailOverviewOut(BaseModel):
    providers: list[EmailProviderInfo]
    accounts: list[EmailAccountOut]
    needs_review_count: int = 0
    recent_messages: list[EmailMessageOut] = Field(default_factory=list)
    review_queue: list[EmailMessageOut] = Field(default_factory=list)
    recent_runs: list[EmailSyncRunOut] = Field(default_factory=list)
    email_sync_enabled: bool = False
    email_sync_frequency: str = "every_6h"
    notes: str = ""


class JobMatchComponentOut(BaseModel):
    key: str
    label: str
    weight: int
    points_earned: float
    points_possible: float
    status: str
    notes: list[str] = Field(default_factory=list)
    matched: list[str] = Field(default_factory=list)
    missing: list[str] = Field(default_factory=list)
    concerns: list[str] = Field(default_factory=list)


class JobMatchConfidenceOut(BaseModel):
    label: str
    overall: float
    profile_completeness: float
    job_completeness: float
    insufficient_candidate_components: list[str] = Field(default_factory=list)
    insufficient_job_components: list[str] = Field(default_factory=list)


class JobMatchEvidenceOut(BaseModel):
    type: str
    label: str
    value: str
    source: str = ""


class JobMatchResultOut(BaseModel):
    job_id: int
    overall_score: int
    match_category: str
    score_breakdown: list[JobMatchComponentOut]
    matching_skills: list[str] = Field(default_factory=list)
    missing_required_skills: list[str] = Field(default_factory=list)
    missing_preferred_skills: list[str] = Field(default_factory=list)
    relevant_projects: list[str] = Field(default_factory=list)
    relevant_experience: list[str] = Field(default_factory=list)
    eligibility_concerns: list[str] = Field(default_factory=list)
    evidence: list[JobMatchEvidenceOut] = Field(default_factory=list)
    explanation: str = ""
    confidence: JobMatchConfidenceOut
    method: str = "deterministic_v3"
    weights: dict[str, int] = Field(default_factory=dict)
    insufficient_data: dict[str, list[str]] = Field(default_factory=dict)
    ai_used: bool = False
    ai_provider: str = ""
    ai_model: str = ""
    ai_status: str = "not_requested"
    ai_note: str = ""
    cached: bool = False
    profile_fingerprint: str = ""
    job_fingerprint: str = ""
    computed_at: datetime | None = None


class JobMatchRequest(BaseModel):
    force_refresh: bool = False
    use_ai: bool = True


class JobMatchBatchRequest(BaseModel):
    job_ids: list[int] = Field(default_factory=list, max_length=50)
    force_refresh: bool = False
    use_ai: bool = True


class JobMatchBatchResponse(BaseModel):
    profile_fingerprint: str
    results: list[JobMatchResultOut]
    warnings: list[str] = Field(default_factory=list)


class AIProviderStatusOut(BaseModel):
    configured: bool = False
    enabled: bool = False
    verified: bool = False
    available: bool = False
    state: str = "unconfigured"
    models: list[str] = Field(default_factory=list)
    local_daily: dict[str, Any] = Field(default_factory=dict)
    provider_quota: str = ""
    last_success_at: str | None = None
    last_success_model: str = ""
    last_success_task: str = ""
    last_error_at: str | None = None
    last_error: str = ""
    circuit_open_until: str | None = None
    rate_limited_until: str | None = None


class AIUsageSnapshotOut(BaseModel):
    day: str
    requests: int = 0
    failed: int = 0
    rate_limited: int = 0
    fallbacks: int = 0
    prompt_tokens: int = 0
    completion_tokens: int = 0
    total_tokens: int = 0
    estimated_cost_inr: float = 0.0
    local_daily_limit: int = 0
    local_daily_remaining: int = 0


class AIStatusOut(BaseModel):
    primary_provider: str = "none"
    fallback_provider: str = "none"
    last_successful_request: dict[str, Any] | None = None
    recent_errors: list[dict[str, Any]] = Field(default_factory=list)
    usage: AIUsageSnapshotOut
    providers: dict[str, AIProviderStatusOut] = Field(default_factory=dict)
    routes: dict[str, list[str]] = Field(default_factory=dict)
    free_models: dict[str, list[str]] = Field(default_factory=dict)
    paid_usage_ceiling_inr: float = 0.0
    prompt_version: str = ""
    cache_enabled: bool = True
    policy_error: str = ""
    usage_error: str = ""
    notes: str = ""


class AutomationSettingsOut(BaseModel):
    id: int = 1
    enabled: bool = False
    paused: bool = False
    emergency_stop: bool = False
    daily_limit: int = 5
    min_match_score: int = 70
    allowed_locations: str = ""
    allowed_roles: str = ""
    excluded_companies: str = ""
    mode: str = "mock"
    default_query: str = "software engineering intern"
    schedule_frequency: str = "daily"
    schedule_timezone: str = "UTC"
    email_sync_enabled: bool = False
    email_sync_frequency: str = "every_6h"
    updated_at: datetime | None = None
    model_config = {"from_attributes": True}


class AutomationSettingsIn(BaseModel):
    enabled: bool = False
    paused: bool = False
    emergency_stop: bool = False
    daily_limit: int = Field(default=5, ge=1, le=50)
    min_match_score: int = Field(default=70, ge=0, le=100)
    allowed_locations: str = Field(default="", max_length=2000)
    allowed_roles: str = Field(default="", max_length=2000)
    excluded_companies: str = Field(default="", max_length=2000)
    mode: Literal["mock", "manual_review_only"] = "mock"
    default_query: str = Field(default="software engineering intern", max_length=120)
    schedule_frequency: Literal["manual", "every_6h", "every_12h", "daily", "weekly"] = "daily"
    schedule_timezone: str = Field(default="UTC", max_length=64)
    email_sync_enabled: bool = False
    email_sync_frequency: Literal["manual", "every_6h", "every_12h", "daily", "weekly"] = "every_6h"


class AutomationRunOut(BaseModel):
    id: int
    kind: str = "manual"
    status: str
    discovered: int
    queued: int
    submitted: int
    failed: int
    message: str = ""
    evaluated: int = 0
    created_at: datetime | None = None
    finished_at: datetime | None = None
    model_config = {"from_attributes": True}


class AutomationLogOut(BaseModel):
    id: int
    run_id: int | None = None
    level: str
    event: str
    message: str
    job_key: str = ""
    created_at: datetime | None = None
    model_config = {"from_attributes": True}


class AutomationQueueItemOut(BaseModel):
    id: int
    run_id: int | None = None
    external_id: str = ""
    source: str = ""
    title: str
    company: str = ""
    location: str = ""
    url: str = ""
    description: str = ""
    match_score: int | None = None
    analysis_mode: str = "rule_based"
    selection_reason: str = ""
    matched_skills: list[str] = Field(default_factory=list)
    missing_skills: list[str] = Field(default_factory=list)
    status: Literal["pending", "approved", "dismissed"] = "pending"
    application_id: int | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None


class AutomationQueueActionIn(BaseModel):
    target_status: Literal["interested", "applied"] = "interested"
    notes: str = Field(default="", max_length=2000)


class AutomationStatusOut(BaseModel):
    settings: AutomationSettingsOut
    last_run: AutomationRunOut | None = None
    recent_runs: list[AutomationRunOut] = Field(default_factory=list)
    counts: dict[str, int] = Field(default_factory=dict)
    queue_size: int = 0
    pending_review_count: int = 0
    new_opportunities_count: int = 0
    review_queue: list[AutomationQueueItemOut] = Field(default_factory=list)
    recent_logs: list[AutomationLogOut] = Field(default_factory=list)
    worker_note: str = ""


class AutomationRunRequest(BaseModel):
    query: str = Field(default="", max_length=100)
    limit: int = Field(default=10, ge=1, le=20)


class AutomationRunResult(BaseModel):
    run: AutomationRunOut
    status: AutomationStatusOut
    runs: list[AutomationRunOut] = Field(default_factory=list)
