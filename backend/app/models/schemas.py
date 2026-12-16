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
    education: list[str] = Field(default_factory=list)
    skills: list[str] = Field(default_factory=list)
    projects: list[str] = Field(default_factory=list)
    experience: list[str] = Field(default_factory=list)
    certifications: list[str] = Field(default_factory=list)
    links: list[str] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)


class ResumeExtractResponse(BaseModel):
    filename: str
    characters: int
    text: str
    structured: ResumeStructured


class ResumeVersionCreate(BaseModel):
    kind: str = Field(default="uploaded", max_length=50)
    label: str = Field(default="", max_length=300)
    source_filename: str = Field(default="", max_length=300)
    target_role: str = Field(default="", max_length=200)
    job_description: str = Field(default="", max_length=30000)
    resume_text: str = Field(min_length=1, max_length=50000)
    structured: dict[str, Any] = Field(default_factory=dict)
    tailored_summary: str = Field(default="", max_length=10000)
    suggested_bullets: list[str] = Field(default_factory=list)


class ResumeVersionOut(BaseModel):
    id: int
    profile_id: int
    kind: str
    label: str
    source_filename: str
    target_role: str
    job_description: str
    resume_text: str
    structured: dict[str, Any] = Field(default_factory=dict)
    tailored_summary: str = ""
    suggested_bullets: list[str] = Field(default_factory=list)
    created_at: datetime | None = None

    model_config = {"from_attributes": True}


class ResumeCompareResponse(BaseModel):
    left_id: int
    right_id: int
    left_label: str = ""
    right_label: str = ""
    summary_changed: bool = False
    added_bullets: list[str] = Field(default_factory=list)
    removed_bullets: list[str] = Field(default_factory=list)
    added_lines: list[str] = Field(default_factory=list)
    removed_lines: list[str] = Field(default_factory=list)



class JobOut(BaseModel):
    id: str
    db_id: int | None = None
    source: str
    title: str
    company: str
    location: str = ""
    country: str = ""
    work_mode: str = ""  # remote/hybrid/onsite/unknown
    url: str = ""
    application_url: str = ""
    description: str = ""
    tags: list[str] = Field(default_factory=list)
    required_skills: list[str] = Field(default_factory=list)
    salary_text: str = ""
    posted_at: str = ""
    discovered_at: str = ""
    last_seen_at: str = ""
    is_expired: bool = False
    job_type: str = ""
    category: str = ""


class JobSearchResponse(BaseModel):
    query: str
    count: int
    total: int = 0
    page: int = 1
    page_size: int = 20
    results: list[JobOut]
    warnings: list[str] = Field(default_factory=list)
    filters_applied: dict[str, Any] = Field(default_factory=dict)


class SavedSearchIn(BaseModel):
    name: str = Field(default="", max_length=200)
    query: str = Field(default="intern", max_length=200)
    filters: dict[str, Any] = Field(default_factory=dict)


class SavedSearchOut(BaseModel):
    id: int
    name: str
    query: str
    filters: dict[str, Any] = Field(default_factory=dict)
    created_at: datetime | None = None
    updated_at: datetime | None = None

    model_config = {"from_attributes": True}


class AnalyzeRequest(BaseModel):
    job_description: str = Field(min_length=20, max_length=30000)
    resume_text: str = Field(default="", max_length=50000)
    skills: str = Field(default="", max_length=4000)
    interests: str = Field(default="", max_length=4000)


class JDAnalysis(BaseModel):
    role_title: str = ""
    seniority: str = ""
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


class AnalyzeResponse(BaseModel):
    analysis: JDAnalysis
    suitability: SuitabilityResult
    model_used: str = ""
    provider_used: str = ""
    usage: AIUsageSummary = Field(default_factory=AIUsageSummary)
    warning: str = ""


class ResumeAssistRequest(BaseModel):
    job_description: str = Field(min_length=20, max_length=30000)
    resume_text: str = Field(min_length=20, max_length=50000)
    target_role: str = Field(default="", max_length=200)


class ResumeAssistResponse(BaseModel):
    tailored_summary: str = ""
    suggested_bullets: list[str] = Field(default_factory=list)
    keywords_to_add: list[str] = Field(default_factory=list)
    formatting_tips: list[str] = Field(default_factory=list)
    caution: str = "Suggestions are based on your provided resume and the job description. Do not add claims you cannot support."
    model_used: str = ""
    provider_used: str = ""
    usage: AIUsageSummary = Field(default_factory=AIUsageSummary)
    warning: str = ""


ApplicationStatus = Literal["saved", "applied", "interview", "offer", "rejected", "queued", "failed", "manual_review"]


class ApplicationIn(BaseModel):
    job_id: str = Field(default="", max_length=200)
    source: str = Field(default="", max_length=100)
    title: str = Field(min_length=1, max_length=300)
    company: str = Field(default="", max_length=300)
    location: str = Field(default="", max_length=200)
    url: str = Field(default="", max_length=2000)
    status: ApplicationStatus = "saved"
    notes: str = Field(default="", max_length=10000)
    job_description: str = Field(default="", max_length=30000)
    match_score: int | None = Field(default=None, ge=0, le=100)


class ApplicationUpdate(BaseModel):
    status: ApplicationStatus | None = None
    notes: str | None = Field(default=None, max_length=10000)
    match_score: int | None = Field(default=None, ge=0, le=100)


class ApplicationOut(ApplicationIn):
    id: int
    created_at: datetime | None = None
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


class AutomationSettingsOut(AutomationSettingsIn):
    id: int
    updated_at: datetime | None = None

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


class AutomationRunOut(BaseModel):
    id: int
    kind: str
    status: str
    discovered: int
    evaluated: int
    queued: int
    submitted: int
    failed: int
    message: str = ""
    created_at: datetime | None = None
    finished_at: datetime | None = None

    model_config = {"from_attributes": True}


class AutomationStatusOut(BaseModel):
    settings: AutomationSettingsOut
    last_run: AutomationRunOut | None = None
    counts: dict[str, int] = Field(default_factory=dict)
    queue_size: int = 0
    recent_logs: list[AutomationLogOut] = Field(default_factory=list)
    worker_note: str = ""


class AutomationRunRequest(BaseModel):
    query: str = Field(default="software engineering intern", min_length=1, max_length=100)
    limit: int = Field(default=10, ge=1, le=20)


class AutomationRunResult(BaseModel):
    run: AutomationRunOut
    status: AutomationStatusOut


class AIProviderStatusOut(BaseModel):
    configured: bool
    enabled: bool
    verified: bool
    available: bool
    state: str
    models: list[str] = Field(default_factory=list)
    local_daily: dict[str, int] = Field(default_factory=dict)
    provider_quota: str = ""
    last_success_at: str | None = None
    last_success_model: str = ""
    last_success_task: str = ""
    last_error_at: str | None = None
    last_error: str = ""
    circuit_open_until: str | None = None
    rate_limited_until: str | None = None


class AIStatusOut(BaseModel):
    primary_provider: str
    fallback_provider: str
    last_successful_request: dict[str, Any] | None = None
    recent_errors: list[dict[str, Any]] = Field(default_factory=list)
    usage: dict[str, Any] = Field(default_factory=dict)
    providers: dict[str, AIProviderStatusOut] = Field(default_factory=dict)
    routes: dict[str, list[str]] = Field(default_factory=dict)
    free_models: dict[str, list[str]] = Field(default_factory=dict)
    paid_usage_ceiling_inr: float = 0.0
    prompt_version: str = ""
    cache_enabled: bool = True
    policy_error: str = ""
    usage_error: str = ""
    notes: str = ""
