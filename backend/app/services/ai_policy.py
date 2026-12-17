"""Free-only model policy and task-based routing.

No request may leave this app unless its provider/model pair is explicitly
allowlisted as free. OpenRouter candidates are additionally verified against
the live OpenRouter catalog and rejected unless they are zero-priced `:free`
variants with structured-output support.
"""

from __future__ import annotations

import json
import logging
import time
from typing import Any

import httpx

from .ai_errors import AIFreePolicyError, AIServiceError
from .ai_utils import _redact

logger = logging.getLogger(__name__)

CANONICAL_TASKS = (
    "resume_parsing",
    "job_description_analysis",
    "job_candidate_matching",
    "skill_gap_analysis",
    "resume_tailoring",
    "cover_letter_generation",
    "application_answers",
    "career_assistance",
)

TASK_ALIASES = {
    "analyze": "job_description_analysis",
    "job_analysis": "job_description_analysis",
    "job": "job_description_analysis",
    "matching": "job_candidate_matching",
    "match": "job_candidate_matching",
    "skills": "skill_gap_analysis",
    "gaps": "skill_gap_analysis",
    "resume": "resume_tailoring",
    "tailor": "resume_tailoring",
    "resume_assist": "resume_tailoring",
    "cover_letter": "cover_letter_generation",
    "answers": "application_answers",
    "career": "career_assistance",
    "chat": "career_assistance",
}

# Gemini remains the primary provider for the production analysis/resume paths.
# OpenRouter candidates are used only when a key is configured and the live
# catalog confirms zero pricing. They are listed after Gemini on core flows and
# before it on optional reasoning-heavy flows.
DEFAULT_TASK_ROUTES: dict[str, tuple[str, ...]] = {
    "resume_parsing": (
        "gemini/gemini-3.5-flash-lite",
        "openrouter/liquid/lfm-3-1.7b:free",
        "openrouter/z-ai/glm-5.3:free",
    ),
    "job_description_analysis": (
        "gemini/gemini-3.5-flash-lite",
        "openrouter/liquid/lfm-3-1.7b:free",
        "openrouter/z-ai/glm-5.3:free",
    ),
    "job_candidate_matching": (
        "gemini/gemini-3.5-flash-lite",
        "openrouter/z-ai/glm-5.3:free",
        "openrouter/nvidia/nemotron-3.5-super-vl:free",
    ),
    "skill_gap_analysis": (
        "gemini/gemini-3.5-flash-lite",
        "openrouter/z-ai/glm-5.3:free",
        "openrouter/meta/muse-ember-1.1:free",
    ),
    "resume_tailoring": (
        "gemini/gemini-3.5-flash-lite",
        "openrouter/meta/muse-ember-1.1:free",
        "openrouter/z-ai/glm-5.3:free",
    ),
    "cover_letter_generation": (
        "openrouter/z-ai/glm-5.3:free",
        "gemini/gemini-3.5-flash-lite",
        "openrouter/meta/muse-ember-1.1:free",
    ),
    "application_answers": (
        "gemini/gemini-3.5-flash-lite",
        "openrouter/meta/muse-ember-1.1:free",
        "openrouter/liquid/lfm-3-1.7b:free",
    ),
    "career_assistance": (
        "openrouter/z-ai/glm-5.3:free",
        "gemini/gemini-3.5-flash-lite",
        "openrouter/nvidia/nemotron-3.5-super-vl:free",
    ),
}

SUPPORTED_PROVIDERS = ("gemini", "openrouter", "nvidia", "ollama", "litellm")

DEFAULT_FREE_MODELS: dict[str, tuple[str, ...]] = {
    "gemini": ("gemini-3.5-flash-lite", "gemini-3.1-flash-lite-preview", "gemini-3.1-flash-lite"),
    "openrouter": (
        "meta/muse-ember-1.1:free",
        "nvidia/nemotron-3.5-super-vl:free",
        "liquid/lfm-3-1.7b:free",
        "z-ai/glm-5.3:free",
    ),
    "nvidia": ("meta/llama-3.1-8b-instruct", "meta/llama-3.3-70b-instruct", "mistralai/mistral-nemotron"),
    "ollama": (),
    "litellm": (),
}

_openrouter_catalog_cache: dict[str, tuple[float, set[str], str]] = {}


def _csv(value: Any) -> list[str]:
    if not value:
        return []
    return [part.strip() for part in str(value).split(",") if part.strip()]


def _settings_value(settings: Any, name: str, default: Any = "") -> Any:
    return getattr(settings, name, default)


def enforce_paid_ceiling(settings: Any) -> None:
    """Fail closed if anyone tries to raise the hard ₹0 paid-usage ceiling."""
    try:
        ceiling = float(_settings_value(settings, "ai_paid_usage_ceiling_inr", 0.0) or 0.0)
    except (TypeError, ValueError):
        ceiling = -1.0
    if ceiling != 0.0:
        raise AIFreePolicyError(
            "Paid AI usage is disabled. The application-wide paid ceiling must remain ₹0."
        )


def normalize_task(task: str | None) -> str:
    key = str(task or "").strip().lower().replace("-", "_").replace(" ", "_")
    key = TASK_ALIASES.get(key, key)
    if key not in CANONICAL_TASKS:
        raise AIFreePolicyError(
            "Unknown AI task. Expected one of: " + ", ".join(CANONICAL_TASKS)
        )
    return key


def parse_candidate(candidate: str) -> tuple[str, str]:
    """Parse ``provider/model`` without splitting model IDs such as ``x:free``."""
    provider, sep, model = str(candidate).strip().partition("/")
    if not sep or not provider or not model:
        raise AIFreePolicyError(
            "Invalid model route. Use provider/model identifiers."
        )
    if provider not in SUPPORTED_PROVIDERS:
        raise AIFreePolicyError(f"Provider '{provider}' is not supported.")
    return provider, model


def free_models_for(provider: str, settings: Any) -> set[str]:
    field = {
        "gemini": "gemini_free_models",
        "openrouter": "openrouter_free_models",
        "nvidia": "nvidia_free_models",
        "ollama": "ollama_free_models",
        "litellm": "litellm_free_models",
    }.get(provider, "")
    configured = set(_csv(_settings_value(settings, field, "")))
    if configured:
        return configured
    return set(DEFAULT_FREE_MODELS.get(provider, ()))


def is_free_candidate(provider: str, model: str, settings: Any) -> bool:
    """Return True only for explicitly allowlisted free provider/model pairs."""
    enforce_paid_ceiling(settings)
    if provider not in SUPPORTED_PROVIDERS:
        return False
    if model not in free_models_for(provider, settings):
        return False
    if provider == "openrouter":
        # A :free suffix is only valid on catalog variants, never on arbitrary IDs.
        return model.endswith(":free")
    if provider == "nvidia":
        # Hosted NIM free access is for prototyping. A key alone is not proof of
        # free production access; an operator must explicitly confirm it.
        return bool(_settings_value(settings, "nvidia_enabled", False)) and bool(
            _settings_value(settings, "nvidia_free_tier_confirmed", False)
        )
    if provider == "ollama":
        return bool(_settings_value(settings, "ollama_enabled", False))
    if provider == "litellm":
        return bool(_settings_value(settings, "litellm_enabled", False))
    return True


def validate_candidate(provider: str, model: str, settings: Any) -> tuple[str, str]:
    if not is_free_candidate(provider, model, settings):
        raise AIFreePolicyError(
            f"Model '{provider}/{model}' is not an approved free model. "
            "Paid and unknown model identifiers are rejected."
        )
    return provider, model


def provider_configured(provider: str, settings: Any) -> bool:
    if provider == "gemini":
        return bool(_settings_value(settings, "gemini_api_key", ""))
    if provider == "openrouter":
        return bool(_settings_value(settings, "openrouter_api_key", "")) and bool(
            _settings_value(settings, "openrouter_enabled", False)
        )
    if provider == "nvidia":
        return (
            bool(_settings_value(settings, "nvidia_api_key", ""))
            and bool(_settings_value(settings, "nvidia_enabled", False))
            and bool(_settings_value(settings, "nvidia_free_tier_confirmed", False))
        )
    if provider == "ollama":
        return bool(_settings_value(settings, "ollama_enabled", False))
    if provider == "litellm":
        return bool(_settings_value(settings, "litellm_enabled", False))
    return False


def resolve_routes(settings: Any) -> dict[str, list[str]]:
    """Return task routes with only explicitly allowlisted free candidates."""
    enforce_paid_ceiling(settings)
    routes: dict[str, list[str]] = {
        task: list(candidates) for task, candidates in DEFAULT_TASK_ROUTES.items()
    }
    raw = str(_settings_value(settings, "ai_task_routes_json", "") or "").strip()
    if not raw:
        preferred_gemini: list[str] = []
        primary_gemini = str(_settings_value(settings, "gemini_model", "") or "").strip()
        if primary_gemini:
            preferred_gemini.append(primary_gemini)
        preferred_gemini.extend(_csv(_settings_value(settings, "gemini_fallback_models", "")))
        valid_gemini = [
            f"gemini/{model}"
            for model in dict.fromkeys(preferred_gemini)
            if is_free_candidate("gemini", model, settings)
        ]
        if valid_gemini:
            for task, candidates in routes.items():
                merged: list[str] = []
                inserted = False
                for candidate in candidates:
                    if candidate.startswith("gemini/"):
                        if not inserted:
                            merged.extend(valid_gemini)
                            inserted = True
                    else:
                        merged.append(candidate)
                if not inserted:
                    merged = valid_gemini + merged
                routes[task] = list(dict.fromkeys(merged))
        return routes
    try:
        override = json.loads(raw)
    except Exception as exc:
        raise AIFreePolicyError("AI_TASK_ROUTES_JSON must be a valid JSON object.") from exc
    if not isinstance(override, dict):
        raise AIFreePolicyError("AI_TASK_ROUTES_JSON must be a JSON object.")

    for task, candidates in override.items():
        key = str(task)
        try:
            normalized_task = normalize_task(key)
        except AIFreePolicyError:
            logger.warning("Ignoring unknown AI task in route override: %s", _redact(key, settings))
            continue
        if not isinstance(candidates, list):
            raise AIFreePolicyError(f"Routes for '{normalized_task}' must be a JSON list.")
        accepted: list[str] = []
        for candidate in candidates:
            try:
                provider, model = parse_candidate(str(candidate))
                validate_candidate(provider, model, settings)
            except AIFreePolicyError as exc:
                logger.warning(
                    "Ignoring ineligible free-model route for %s: %s",
                    normalized_task,
                    _redact(str(exc), settings),
                )
                continue
            accepted.append(f"{provider}/{model}")
        if accepted:
            routes[normalized_task] = list(dict.fromkeys(accepted))
    return routes


def free_model_snapshot(settings: Any) -> dict[str, list[str]]:
    return {provider: sorted(free_models_for(provider, settings)) for provider in SUPPORTED_PROVIDERS}


async def verify_openrouter_model(model: str, settings: Any) -> tuple[bool, str]:
    """Verify a model against OpenRouter's live zero-price catalog. Fails closed."""
    if not model.endswith(":free"):
        return False, "not an OpenRouter :free variant"
    if model not in free_models_for("openrouter", settings):
        return False, "not in the configured free-model allowlist"
    base_url = str(_settings_value(settings, "openrouter_base_url", "https://openrouter.ai/api/v1")).rstrip("/")
    ttl = max(60, int(_settings_value(settings, "ai_openrouter_catalog_ttl_seconds", 3600) or 3600))
    now = time.monotonic()
    cached = _openrouter_catalog_cache.get(base_url)
    if cached and now - cached[0] < ttl:
        qualified, error = cached[1], cached[2]
        if model in qualified:
            return True, "verified zero-priced :free model"
        return False, error or "not listed as a zero-priced structured-output free model"

    timeout = float(_settings_value(settings, "openrouter_timeout_seconds", 20.0) or 20.0)
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            response = await client.get(f"{base_url}/models")
        if response.status_code >= 400:
            return False, f"OpenRouter catalog unavailable (HTTP {response.status_code})"
        payload = response.json()
        rows = payload.get("data", []) if isinstance(payload, dict) else []
    except Exception as exc:
        return False, f"OpenRouter catalog unavailable ({type(exc).__name__})"

    qualified: set[str] = set()
    for row in rows:
        if not isinstance(row, dict):
            continue
        model_id = str(row.get("id") or "")
        pricing = row.get("pricing") or {}
        supported = row.get("supported_parameters") or []
        if not model_id.endswith(":free"):
            continue
        try:
            prompt_price = float(pricing.get("prompt", "1"))
            completion_price = float(pricing.get("completion", "1"))
        except (TypeError, ValueError):
            continue
        if prompt_price == 0.0 and completion_price == 0.0 and "structured_outputs" in supported:
            qualified.add(model_id)
    error = "not listed as a zero-priced structured-output free model"
    _openrouter_catalog_cache[base_url] = (now, qualified, error)
    if model in qualified:
        return True, "verified zero-priced :free model"
    return False, error
