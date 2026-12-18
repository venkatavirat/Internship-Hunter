"""Generate legacy AI golden fixtures by loading the old Python services with stubbed deps.

This script is a development/audit tool only. It reads the legacy backend files,
runs their pure AI workflow functions with identical inputs, and writes
`tests/fixtures/legacy-ai-parity.json`. The MERN runtime never imports Python.
"""
from __future__ import annotations

import asyncio
import copy
import importlib.util
import json
import sys
import types
from pathlib import Path
from types import SimpleNamespace
from typing import Any

ROOT = Path(__file__).resolve().parents[3]
LEGACY = ROOT / "backend" / "app"
OUT = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "legacy-ai-parity.json"

sys.modules.setdefault("app", types.ModuleType("app"))
sys.modules["app"].__path__ = [str(LEGACY)]
sys.modules.setdefault("app.services", types.ModuleType("app.services"))
sys.modules["app.services"].__path__ = [str(LEGACY / "services")]

# Minimal fake settings matching legacy config defaults.
DEFAULT_SETTINGS: dict[str, Any] = {
    "ai_provider_mode": "auto", "ai_paid_usage_ceiling_inr": 0.0,
    "ai_daily_request_limit": 200, "ai_provider_daily_request_limit": 100,
    "ai_openrouter_daily_request_limit": 50, "ai_daily_token_limit": 2_000_000,
    "ai_cache_enabled": True, "ai_cache_ttl_seconds": 3600,
    "ai_circuit_failure_threshold": 3, "ai_circuit_cooldown_seconds": 300,
    "ai_prompt_version": "2026-12-15-v1", "ai_temperature": 0.2,
    "ai_openrouter_catalog_ttl_seconds": 3600, "ai_task_routes_json": "",
    "gemini_model": "gemini-3.5-flash-lite",
    "gemini_fallback_models": "gemini-3.1-flash-lite-preview,gemini-3.1-flash-lite",
    "gemini_free_models": "gemini-3.5-flash-lite,gemini-3.1-flash-lite-preview,gemini-3.1-flash-lite",
    "gemini_timeout_seconds": 20.0, "gemini_api_key": "",
    "openrouter_api_key": "", "openrouter_base_url": "https://openrouter.ai/api/v1",
    "openrouter_enabled": False, "openrouter_model": "",
    "openrouter_free_models": "meta/muse-ember-1.1:free,nvidia/nemotron-3.5-super-vl:free,liquid/lfm-3-1.7b:free,z-ai/glm-5.3:free",
    "openrouter_timeout_seconds": 20.0,
    "nvidia_model": "meta/llama-3.1-8b-instruct",
    "nvidia_fallback_models": "meta/llama-3.3-70b-instruct,mistralai/mistral-nemotron",
    "nvidia_base_url": "https://integrate.api.nvidia.com/v1", "nvidia_enabled": False,
    "nvidia_free_tier_confirmed": False, "nvidia_api_key": "",
    "nvidia_free_models": "meta/llama-3.1-8b-instruct,meta/llama-3.3-70b-instruct,mistralai/mistral-nemotron",
    "nvidia_timeout_seconds": 15.0,
    "ollama_enabled": False, "ollama_base_url": "http://127.0.0.1:11434",
    "ollama_model": "", "ollama_free_models": "", "ollama_timeout_seconds": 30.0,
    "ai_timeout_seconds": 20.0, "ai_max_retries": 2, "ai_retry_delay_seconds": 0.0,
    "ai_total_budget_seconds": 25.0,
    "litellm_enabled": False, "litellm_base_url": "http://127.0.0.1:4000",
    "litellm_model": "internship-hunter", "litellm_master_key": "",
    "litellm_free_models": "", "litellm_timeout_seconds": 20.0,
}


def make_settings(**overrides: Any) -> Any:
    data = dict(DEFAULT_SETTINGS)
    data.update(overrides)
    return SimpleNamespace(**data)


CURRENT_SETTINGS = make_settings()


def load_module(name: str, path: Path) -> Any:
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


# --- httpx stub (records requests, returns scripted responses) ---
HTTP_REQUESTS: list[dict[str, Any]] = []
HTTP_HANDLER: Any = None


class FakeResponse:
    def __init__(self, status_code: int, payload: Any):
        self.status_code = status_code
        self._payload = payload

    def json(self) -> Any:
        return copy.deepcopy(self._payload)


class FakeAsyncClient:
    def __init__(self, *args: Any, **kwargs: Any):
        self.timeout = kwargs.get("timeout")

    async def __aenter__(self) -> "FakeAsyncClient":
        return self

    async def __aexit__(self, *args: Any) -> None:
        return None

    async def post(self, url: str, headers: dict[str, str] | None = None, json: Any = None) -> FakeResponse:
        HTTP_REQUESTS.append({"method": "POST", "url": url, "headers": headers or {}, "body": copy.deepcopy(json), "timeout": self.timeout})
        return HTTP_HANDLER(url, headers or {}, json)

    async def get(self, url: str, headers: dict[str, str] | None = None) -> FakeResponse:
        HTTP_REQUESTS.append({"method": "GET", "url": url, "headers": headers or {}, "body": None, "timeout": self.timeout})
        return HTTP_HANDLER(url, headers or {}, None)


httpx_stub = types.ModuleType("httpx")
httpx_stub.Response = FakeResponse  # type: ignore[attr-defined]
httpx_stub.AsyncClient = FakeAsyncClient  # type: ignore[attr-defined]
httpx_stub.TimeoutException = type("TimeoutException", (Exception,), {})  # type: ignore[attr-defined]
httpx_stub.TransportError = type("TransportError", (Exception,), {})  # type: ignore[attr-defined]
sys.modules["httpx"] = httpx_stub

# --- config stub ---
config_stub = types.ModuleType("app.config")
config_stub.get_settings = lambda: CURRENT_SETTINGS  # type: ignore[attr-defined]
sys.modules["app.config"] = config_stub

ai_errors = load_module("app.services.ai_errors", LEGACY / "services" / "ai_errors.py")
ai_utils = load_module("app.services.ai_utils", LEGACY / "services" / "ai_utils.py")
ai_policy = load_module("app.services.ai_policy", LEGACY / "services" / "ai_policy.py")

# --- ai_service capture stub ---
AI_CALLS: list[dict[str, Any]] = []
AI_NEXT: dict[str, Any] = {}


async def fake_chat_json_with_meta(system: str, user: str, *, task: str = "job_description_analysis", validator: Any = None) -> Any:
    AI_CALLS.append({"system": system, "user": user, "task": task})
    if AI_NEXT.get("error"):
        raise ai_errors.AIServiceError(AI_NEXT["error"])
    data = copy.deepcopy(AI_NEXT["data"])
    if validator is not None:
        validator(data)
    return SimpleNamespace(
        data=data, model_used="gemini/gemini-3.5-flash-lite(direct)", provider="gemini",
        task=task, cached=False,
        tokens=AI_NEXT.get("tokens", {"prompt_tokens": 12, "completion_tokens": 8, "total_tokens": 20}),
    )


ai_service_stub = types.ModuleType("app.services.ai_service")
ai_service_stub.chat_json_with_meta = fake_chat_json_with_meta  # type: ignore[attr-defined]
ai_service_stub.AIServiceError = ai_errors.AIServiceError  # type: ignore[attr-defined]
sys.modules["app.services.ai_service"] = ai_service_stub

matching_service = load_module("app.services.matching_service", LEGACY / "services" / "matching_service.py")

# --- schemas stub ---
schemas_stub = types.ModuleType("app.models.schemas")


class SchemaStub:
    _defaults: dict[str, Any] = {}

    def __init__(self, **kwargs: Any):
        for key, value in self._defaults.items():
            setattr(self, key, copy.deepcopy(value))
        for key, value in kwargs.items():
            setattr(self, key, value)


def make_schema(name: str, defaults: dict[str, Any] | None = None) -> Any:
    cls = type(name, (SchemaStub,), {"_defaults": defaults or {}})
    setattr(schemas_stub, name, cls)
    return cls


make_schema("AIUsageSummary", {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0, "estimated_cost_inr": 0.0})
make_schema("JDAnalysis", {"role_title": "", "seniority": "unknown", "required_skills": [], "preferred_skills": [], "responsibilities": [], "keywords": [], "summary": ""})
make_schema("SkillGapItem", {"skill": "", "status": "missing", "suggestion": ""})
make_schema("SuitabilityResult", {"score": 0, "verdict": "", "strengths": [], "gaps": [], "recommendations": [], "skill_gap_analysis": []})
make_schema("JobMatchComponentOut", {"key": "", "label": "", "weight": 0, "points_earned": 0.0, "points_possible": 0.0, "status": "", "notes": [], "matched": [], "missing": [], "concerns": []})
make_schema("AnalyzeResponse", {"analysis": None, "suitability": None, "analysis_mode": "ai", "ai_used": True, "confidence_label": "", "score_breakdown": [], "relevant_projects": [], "relevant_experience": [], "eligibility_concerns": [], "model_used": "", "provider_used": "", "usage": None, "warning": ""})
make_schema("ResumeStructured", {"name": "", "email": "", "phone": "", "location": "", "links": [], "skills": [], "education": [], "projects": [], "experience": [], "certifications": [], "raw_sections": {}, "warnings": []})
make_schema("ResumeAssistRequest", {"job_description": "", "resume_text": "", "target_role": ""})
make_schema("ResumeAssistResponse", {"tailored_summary": "", "suggested_bullets": [], "keywords_to_add": [], "formatting_tips": [], "analysis_mode": "ai", "ai_used": True, "model_used": "", "provider_used": "", "usage": None, "caution": "Review every suggestion. Do not add claims you cannot defend.", "warning": ""})
sys.modules["app.models"] = types.ModuleType("app.models")
sys.modules["app.models.schemas"] = schemas_stub
sys.modules["pdfplumber"] = types.ModuleType("pdfplumber")
try:
    import defusedxml  # noqa: F401
except Exception:
    defusedxml_stub = types.ModuleType("defusedxml")
    defusedxml_stub.ElementTree = __import__("xml.etree.ElementTree", fromlist=["ElementTree"])
    sys.modules["defusedxml"] = defusedxml_stub

analysis_service = load_module("app.services.analysis_service", LEGACY / "services" / "analysis_service.py")
resume_service = load_module("app.services.resume_service", LEGACY / "services" / "resume_service.py")
ai_providers = load_module("app.services.ai_providers", LEGACY / "services" / "ai_providers.py")


def to_dict(value: Any) -> Any:
    if isinstance(value, SchemaStub):
        return {k: to_dict(v) for k, v in value.__dict__.items()}
    if isinstance(value, SimpleNamespace):
        return {k: to_dict(v) for k, v in value.__dict__.items()}
    if isinstance(value, list):
        return [to_dict(v) for v in value]
    if isinstance(value, tuple):
        return [to_dict(v) for v in value]
    if isinstance(value, dict):
        return {k: to_dict(v) for k, v in value.items()}
    return value


# ---------- Shared identical inputs ----------
PROFILE = {
    "name": "Asha Rao", "location": "Pune, India", "skills": "Python, React, SQL, Git",
    "education": "B.Tech Computer Science, 2027", "interests": "Web development, AI",
    "projects": "Built a React dashboard with Python FastAPI backend",
    "experience": "Summer intern at Acme, built REST APIs in Python",
    "certifications": "AWS Cloud Practitioner", "resume_text": "Asha Rao\nSkills: Python, React, SQL\nEducation: B.Tech Computer Science 2027\nProjects: React dashboard with Python FastAPI",
}
JOB = {
    "job_id": 101, "title": "Software Engineer Intern", "company": "Example Corp",
    "location": "Remote, India", "work_mode": "remote", "source": "remotive",
    "url": "https://example.com/jobs/101",
    "description": "We are seeking a Software Engineer Intern. Required skills: Python, SQL, Git. Preferred: React, Docker. Build REST APIs and web dashboards. Currently enrolled in a Bachelor's degree program, graduating in 2027.",
    "required_skills": ["Python", "SQL", "Git"], "preferred_skills": ["React", "Docker"],
    "tags": ["python", "react", "sql"],
}
JD_TEXT = "Software Engineer Intern at Example Corp (Remote). Required skills: Python, SQL, Git. Preferred: React, Docker. Responsibilities: Build REST APIs and React dashboards. Currently pursuing B.Tech Computer Science, graduating 2027."
RESUME_TEXT = "Asha Rao\nEmail: asha@example.com\nSkills: Python, React, SQL, Git\nEducation: B.Tech Computer Science, 2027\nProjects: Built a React dashboard with Python FastAPI backend\nExperience: Summer intern at Acme, built REST APIs in Python"


def main() -> None:
    global CURRENT_SETTINGS, HTTP_HANDLER, HTTP_REQUESTS, AI_NEXT
    fixtures: dict[str, Any] = {}

    # ---------- policy goldens ----------
    default_settings = make_settings()
    routes = ai_policy.resolve_routes(default_settings)
    fixtures["policy"] = {
        "canonical_tasks": list(ai_policy.CANONICAL_TASKS),
        "supported_providers": list(ai_policy.SUPPORTED_PROVIDERS),
        "task_aliases": dict(ai_policy.TASK_ALIASES),
        "default_task_routes": {k: list(v) for k, v in ai_policy.DEFAULT_TASK_ROUTES.items()},
        "default_free_models": {k: list(v) for k, v in ai_policy.DEFAULT_FREE_MODELS.items()},
        "free_model_snapshot_default": ai_policy.free_model_snapshot(default_settings),
        "resolved_routes_default": routes,
        "normalized_tasks": {name: ai_policy.normalize_task(name) for name in list(ai_policy.TASK_ALIASES) + list(ai_policy.CANONICAL_TASKS)},
        "candidate_checks": {
            "gemini_free": ai_policy.is_free_candidate("gemini", "gemini-3.5-flash-lite", default_settings),
            "gemini_paid_rejected": ai_policy.is_free_candidate("gemini", "gemini-2.5-pro", default_settings),
            "openrouter_free": ai_policy.is_free_candidate("openrouter", "z-ai/glm-5.3:free", default_settings),
            "openrouter_no_suffix_rejected": ai_policy.is_free_candidate("openrouter", "z-ai/glm-5.3", default_settings),
            "nvidia_disabled_rejected": ai_policy.is_free_candidate("nvidia", "meta/llama-3.1-8b-instruct", default_settings),
            "nvidia_enabled_confirmed": ai_policy.is_free_candidate("nvidia", "meta/llama-3.1-8b-instruct", make_settings(nvidia_enabled=True, nvidia_free_tier_confirmed=True)),
            "nvidia_enabled_unconfirmed_rejected": ai_policy.is_free_candidate("nvidia", "meta/llama-3.1-8b-instruct", make_settings(nvidia_enabled=True)),
            "ollama_custom_model_enabled": ai_policy.is_free_candidate("ollama", "llama3.2:latest", make_settings(ollama_enabled=True, ollama_free_models="llama3.2:latest")),
            "litellm_empty_models_rejected": ai_policy.is_free_candidate("litellm", "internship-hunter", make_settings(litellm_enabled=True)),
            "litellm_listed_model": ai_policy.is_free_candidate("litellm", "internship-hunter", make_settings(litellm_enabled=True, litellm_free_models="internship-hunter")),
        },
        "provider_configured": {
            p: ai_policy.provider_configured(p, make_settings(
                gemini_api_key="k", openrouter_api_key="k", openrouter_enabled=True,
                nvidia_api_key="nvapi-testkey123456", nvidia_enabled=True, nvidia_free_tier_confirmed=True,
                ollama_enabled=True, litellm_enabled=True,
            )) for p in ai_policy.SUPPORTED_PROVIDERS
        },
        "override_routes": ai_policy.resolve_routes(make_settings(ai_task_routes_json=json.dumps({
            "job_description_analysis": ["gemini/gemini-3.5-flash-lite", "gemini/paid-model", "openrouter/z-ai/glm-5.3:free"],
            "unknown_task": ["gemini/gemini-3.5-flash-lite"],
        }))),
    }

    # ---------- deterministic matching goldens ----------
    base_match = matching_service.compute_match(PROFILE, JOB)
    fixtures["matching"] = {
        "input": {"profile": PROFILE, "job": JOB},
        "compute_match": base_match,
        "extract_jd_details": matching_service.extract_jd_details(JD_TEXT),
        "profile_fingerprint": matching_service.profile_fingerprint(PROFILE),
        "job_fingerprint": matching_service.job_fingerprint(JOB),
        "merge_ai_explanation": matching_service.merge_ai_explanation(base_match, {
            "explanation": "Strong alignment with core requirements.\nFocus on the React dashboard.",
            "eligibility_concerns": ["Verify graduation year."],
            "evidence": [{"label": "Python project", "value": "Built REST APIs in Python"}],
        }),
        "deterministic_match_system": matching_service.AI_MATCH_SYSTEM,
    }

    # ---------- analysis goldens ----------
    CURRENT_SETTINGS = make_settings()
    AI_CALLS.clear()
    deterministic_analysis = asyncio.run(analysis_service.analyze_job(
        job_description=JD_TEXT, resume_text=PROFILE["resume_text"], skills=PROFILE["skills"],
        interests=PROFILE["interests"], education=PROFILE["education"], projects=PROFILE["projects"],
        experience=PROFILE["experience"], certifications=PROFILE["certifications"], location=PROFILE["location"],
    ))
    ai_analysis_raw = {
        "analysis": {
            "role_title": "Software Engineer Intern", "seniority": "intern",
            "required_skills": ["Python", "SQL", "Git", "python"],
            "preferred_skills": ["React", "Docker", "SQL"],
            "responsibilities": ["Build REST APIs", "Build REST APIs", "Create dashboards"],
            "keywords": ["Python", "SQL"], "summary": "Intern role focused on Python APIs.",
        },
        "suitability": {
            "score": 84.4, "verdict": "good match", "strengths": ["Python", "SQL", "Python"],
            "gaps": ["Docker"], "recommendations": ["Showcase projects"],
            "skill_gap_analysis": [
                {"skill": "Python", "status": "matched", "suggestion": "Evidenced"},
                {"skill": "Docker", "status": "missing", "suggestion": "Learn basics"},
                {"skill": "python", "status": "matched", "suggestion": "Duplicate"},
            ],
        },
    }
    CURRENT_SETTINGS = make_settings(gemini_api_key="test-gemini-key")
    AI_CALLS.clear()
    AI_NEXT = {"data": ai_analysis_raw}
    ai_analysis = asyncio.run(analysis_service.analyze_job(
        job_description=JD_TEXT, resume_text=PROFILE["resume_text"], skills=PROFILE["skills"],
        interests=PROFILE["interests"], education=PROFILE["education"], projects=PROFILE["projects"],
        experience=PROFILE["experience"], certifications=PROFILE["certifications"], location=PROFILE["location"],
    ))
    analysis_ai_prompt = AI_CALLS[0]
    AI_NEXT = {"error": "Gemini (gemini-3.5-flash-lite) error (500): HTTP 500"}
    AI_CALLS.clear()
    ai_analysis_error = asyncio.run(analysis_service.analyze_job(
        job_description=JD_TEXT, resume_text=PROFILE["resume_text"], skills=PROFILE["skills"],
        interests=PROFILE["interests"], education=PROFILE["education"], projects=PROFILE["projects"],
        experience=PROFILE["experience"], certifications=PROFILE["certifications"], location=PROFILE["location"],
    ))
    fixtures["analysis"] = {
        "input": {"job_description": JD_TEXT, **PROFILE},
        "system": analysis_service.SYSTEM,
        "deterministic_output": deterministic_analysis,
        "ai": {"prompt": analysis_ai_prompt, "response": ai_analysis_raw, "output": ai_analysis},
        "ai_error_output": ai_analysis_error,
    }

    # ---------- resume assist goldens ----------
    CURRENT_SETTINGS = make_settings()
    AI_CALLS.clear()
    resume_payload = {"job_description": JD_TEXT, "resume_text": RESUME_TEXT, "target_role": "Software Engineer Intern"}
    deterministic_resume = asyncio.run(resume_service.assist_resume(resume_service.ResumeAssistRequest(**resume_payload)))
    resume_ai_raw = {
        "tailored_summary": "Asha Rao targeting Software Engineer Intern with Python and SQL evidence.",
        "suggested_bullets": ["Built REST APIs in Python", "Created React dashboard"],
        "keywords_to_add": ["Docker"], "formatting_tips": ["Keep to one page"],
    }
    CURRENT_SETTINGS = make_settings(gemini_api_key="test-gemini-key")
    AI_CALLS.clear()
    AI_NEXT = {"data": resume_ai_raw}
    ai_resume = asyncio.run(resume_service.assist_resume(resume_service.ResumeAssistRequest(**resume_payload)))
    resume_ai_prompt = AI_CALLS[0]
    AI_NEXT = {"error": "Gemini (gemini-3.5-flash-lite) error (500): HTTP 500"}
    AI_CALLS.clear()
    ai_resume_error = asyncio.run(resume_service.assist_resume(resume_service.ResumeAssistRequest(**resume_payload)))
    fixtures["resume"] = {
        "input": resume_payload, "system": resume_service.SYSTEM,
        "deterministic_output": deterministic_resume,
        "ai": {"prompt": resume_ai_prompt, "response": resume_ai_raw, "output": ai_resume},
        "ai_error_output": ai_resume_error,
    }

    # ---------- match AI enhancement goldens ----------
    CURRENT_SETTINGS = make_settings()
    AI_CALLS.clear()
    no_provider_enhance = asyncio.run(matching_service.maybe_enhance_with_ai(base_match, profile=PROFILE, job=JOB))
    match_ai_raw = {
        "explanation": "Strong alignment with core requirements.\nFocus on React.",
        "eligibility_concerns": ["Verify graduation year."],
        "evidence": [{"label": "Python APIs", "value": "Built REST APIs in Python"}],
    }
    CURRENT_SETTINGS = make_settings(gemini_api_key="test-gemini-key")
    AI_CALLS.clear()
    AI_NEXT = {"data": match_ai_raw}
    ai_match = asyncio.run(matching_service.maybe_enhance_with_ai(base_match, profile=PROFILE, job=JOB))
    match_ai_prompt = AI_CALLS[0]
    AI_NEXT = {"error": "Gemini (gemini-3.5-flash-lite) error (500): HTTP 500"}
    AI_CALLS.clear()
    ai_match_error = asyncio.run(matching_service.maybe_enhance_with_ai(base_match, profile=PROFILE, job=JOB))
    fixtures["match_ai"] = {
        "no_provider_output": no_provider_enhance,
        "ai": {"prompt": match_ai_prompt, "response": match_ai_raw, "output": ai_match},
        "ai_error_output": ai_match_error,
    }

    # ---------- provider request/response goldens ----------
    messages = [{"role": "system", "content": "Return JSON only."}, {"role": "user", "content": "Say ok."}]
    provider_cases: list[dict[str, Any]] = []

    def run_provider_case(name: str, provider: str, model: str, settings: Any, handler: Any) -> None:
        global CURRENT_SETTINGS, HTTP_HANDLER, HTTP_REQUESTS
        CURRENT_SETTINGS = settings
        HTTP_REQUESTS = []
        HTTP_HANDLER = handler
        fn = getattr(ai_providers, f"call_{provider}")
        result = asyncio.run(fn(messages, model, settings, None))
        provider_cases.append({
            "name": name, "provider": provider, "model": model, "messages": messages,
            "settings": {
                "gemini_api_key": settings.gemini_api_key,
                "openrouter_api_key": settings.openrouter_api_key, "openrouter_enabled": settings.openrouter_enabled,
                "openrouter_base_url": settings.openrouter_base_url,
                "nvidia_api_key": settings.nvidia_api_key, "nvidia_enabled": settings.nvidia_enabled,
                "nvidia_free_tier_confirmed": settings.nvidia_free_tier_confirmed, "nvidia_base_url": settings.nvidia_base_url,
                "ollama_enabled": settings.ollama_enabled, "ollama_free_models": settings.ollama_free_models,
                "ollama_base_url": settings.ollama_base_url,
                "litellm_enabled": settings.litellm_enabled, "litellm_free_models": settings.litellm_free_models,
                "litellm_base_url": settings.litellm_base_url, "litellm_master_key": settings.litellm_master_key,
                "temperature": settings.ai_temperature, "max_retries": settings.ai_max_retries,
            },
            "requests": HTTP_REQUESTS,
            "result": {"text": result.text, "model_used": result.model_used, "tokens": result.tokens},
        })

    def json_response(status: int, payload: Any) -> FakeResponse:
        return FakeResponse(status, payload)

    gemini_payload = {"candidates": [{"content": {"parts": [{"text": '{"ok": true}'}]}}], "usageMetadata": {"promptTokenCount": 3, "candidatesTokenCount": 2, "totalTokenCount": 5}}

    run_provider_case("gemini_success", "gemini", "gemini-3.5-flash-lite",
                      make_settings(gemini_api_key="test-gemini-key"),
                      lambda url, headers, body: json_response(200, gemini_payload))

    attempts = {"count": 0}

    def gemini_retry_handler(url: str, headers: dict[str, str], body: Any) -> FakeResponse:
        attempts["count"] += 1
        if attempts["count"] == 1:
            return json_response(429, {"error": {"message": "rate limited"}})
        return json_response(200, gemini_payload)

    run_provider_case("gemini_429_then_success_retry", "gemini", "gemini-3.5-flash-lite",
                      make_settings(gemini_api_key="test-gemini-key", ai_retry_delay_seconds=0.0),
                      gemini_retry_handler)

    def openai_success_handler(label_model: str) -> Any:
        return lambda url, headers, body: json_response(200, {
            "model": body.get("model", label_model),
            "choices": [{"message": {"content": '{"ok": true}'}}],
            "usage": {"prompt_tokens": 4, "completion_tokens": 1, "total_tokens": 5},
        })

    run_provider_case("openrouter_success", "openrouter", "z-ai/glm-5.3:free",
                      make_settings(openrouter_api_key="sk-test-openrouter-key-123456", openrouter_enabled=True),
                      openai_success_handler("z-ai/glm-5.3:free"))
    run_provider_case("nvidia_success", "nvidia", "meta/llama-3.1-8b-instruct",
                      make_settings(nvidia_api_key="nvapi-test-key-1234567890", nvidia_enabled=True, nvidia_free_tier_confirmed=True),
                      openai_success_handler("meta/llama-3.1-8b-instruct"))
    run_provider_case("ollama_success", "ollama", "llama3.2:latest",
                      make_settings(ollama_enabled=True, ollama_free_models="llama3.2:latest"),
                      openai_success_handler("llama3.2:latest"))
    run_provider_case("litellm_success", "litellm", "internship-hunter",
                      make_settings(litellm_enabled=True, litellm_free_models="internship-hunter", litellm_master_key="test-master-key"),
                      openai_success_handler("internship-hunter"))

    fixtures["providers"] = provider_cases

    # Legacy failure chain formatting (safe HTTP error -> retry wrapper -> router failure message).
    failure_settings = make_settings(ai_retry_delay_seconds=0.0)
    async def failing_call() -> Any:
        raise ai_utils._safe_http_error(500, FakeResponse(500, {"error": {"message": ""}}), failure_settings, "Gemini (gemini-3.5-flash-lite)")
    try:
        asyncio.run(ai_utils._with_retries(
            failing_call, attempts=failure_settings.ai_max_retries,
            delay_seconds=failure_settings.ai_retry_delay_seconds,
            label="Gemini gemini-3.5-flash-lite", deadline=None,
        ))
        retry_error = ""
    except ai_errors.AIServiceError as exc:
        retry_error = str(exc)
    execute_error = f"No eligible free AI provider is available. gemini: {retry_error}"
    redacted_reason = ai_utils._redact(execute_error, failure_settings)
    fixtures["provider_failure_chain"] = {
        "http_status": 500,
        "retry_error": retry_error,
        "execute_error": execute_error,
        "redacted_reason": redacted_reason,
        "analysis_warning": f"AI analysis unavailable ({redacted_reason}); showing rule-based deterministic analysis.",
        "resume_warning": f"AI resume assistant unavailable ({redacted_reason}); showing rule-based suggestions grounded in your resume.",
        "match_note": f"Deterministic score shown. AI explanation unavailable: {execute_error[:180]}",
    }

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(to_dict(fixtures), indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"wrote {OUT} ({len(provider_cases)} provider cases)")


if __name__ == "__main__":
    main()
