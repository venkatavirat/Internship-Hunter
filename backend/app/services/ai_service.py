"""Task-aware multi-provider AI orchestration with hard free-only enforcement."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
from dataclasses import dataclass, field
from typing import Any, Callable

from ..config import get_settings
from . import ai_policy, ai_providers
from .ai_errors import (
    AIFreePolicyError,
    AIServiceError,
    AIQuotaExceeded,
    AITransientError,
)
from .ai_usage import UsageManager, build_ai_status
from .ai_utils import (
    _budget_exhausted,
    _extract_json,
    _redact,
    _safe_http_error,
    _with_retries,
)

logger = logging.getLogger(__name__)

usage_manager = UsageManager()
_inflight_lock = asyncio.Lock()
_inflight: dict[str, asyncio.Future["AIResult"]] = {}


@dataclass
class AIResult:
    data: dict[str, Any]
    model_used: str
    provider: str = ""
    task: str = ""
    cached: bool = False
    tokens: dict[str, int] = field(default_factory=dict)


def _cache_key(
    *,
    task: str,
    system: str,
    user: str,
    settings: Any,
    routes: dict[str, list[str]],
) -> str:
    fingerprint = json.dumps(
        {
            "task": task,
            "system": system,
            "user": user,
            "routes": routes.get(task, []),
            "prompt_version": getattr(settings, "ai_prompt_version", ""),
            "free_models": ai_policy.free_model_snapshot(settings),
        },
        sort_keys=True,
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return hashlib.sha256(fingerprint.encode("utf-8")).hexdigest()


def _failures_message(settings: Any, failures: list[str]) -> str:
    base = "No eligible free AI provider is available."
    if failures:
        base += " " + " | ".join(failures)
    return _redact(base, settings)


async def _execute(
    *,
    messages: list[dict[str, str]],
    task: str,
    settings: Any,
    routes: dict[str, list[str]],
    deadline: float,
    validator: Callable[[dict[str, Any]], None] | None,
) -> AIResult:
    candidates = routes.get(task) or routes.get("job_description_analysis") or []
    failures: list[str] = []
    loop = asyncio.get_running_loop()

    configured_candidates = 0
    for candidate in candidates:
        try:
            provider, _ = ai_policy.parse_candidate(candidate)
        except AIServiceError:
            continue
        if ai_policy.provider_configured(provider, settings):
            configured_candidates += 1
    if configured_candidates == 0:
        raise AIServiceError(
            "AI is not configured. Set GEMINI_API_KEY, or configure an approved free provider."
        )

    for index, candidate in enumerate(candidates):
        if _budget_exhausted(deadline):
            raise AIServiceError("AI request budget exceeded before a free provider responded")
        try:
            provider, model = ai_policy.parse_candidate(candidate)
            ai_policy.validate_candidate(provider, model, settings)
        except AIServiceError as exc:
            failures.append(str(exc))
            continue
        if not ai_policy.provider_configured(provider, settings):
            continue

        later_providers: list[str] = []
        for item in candidates[index + 1 :]:
            try:
                later_providers.append(ai_policy.parse_candidate(item)[0])
            except AIServiceError:
                continue
        has_fallback = any(
            ai_policy.provider_configured(other, settings)
            for other in later_providers
        )

        if provider == "openrouter":
            verified, reason = await ai_policy.verify_openrouter_model(model, settings)
            if not verified:
                safe_reason = _redact(reason, settings)
                failures.append(f"openrouter: {safe_reason}")
                usage_manager.record_failure(
                    provider,
                    model,
                    task,
                    detail=safe_reason,
                    settings=settings,
                    outcome="policy",
                    fallback=has_fallback,
                )
                continue

        blocked_reason = usage_manager.provider_unavailable_reason(provider)
        if blocked_reason:
            failures.append(f"{provider}: {blocked_reason}")
            continue

        reservation = usage_manager.reserve(provider, model, task, settings)
        if not reservation.allowed:
            failures.append(f"{provider}: {reservation.reason}")
            usage_manager.record_failure(
                provider,
                model,
                task,
                detail=reservation.reason,
                settings=settings,
                outcome="quota_exceeded",
                fallback=has_fallback,
            )
            continue

        call = getattr(ai_providers, f"call_{provider}", None)
        if call is None:
            failures.append(f"{provider}: provider adapter unavailable")
            continue
        started = loop.time()
        try:
            response = await call(messages, model, settings, deadline)
            data = _extract_json(response.text)
            if validator is not None:
                try:
                    validator(data)
                except AIServiceError as exc:
                    raise AITransientError(f"schema validation failed: {exc}") from exc
            latency_ms = int((loop.time() - started) * 1000)
            usage_manager.record_success(
                provider,
                model,
                task,
                latency_ms=latency_ms,
                tokens=response.tokens,
                settings=settings,
            )
            return AIResult(
                data=data,
                model_used=response.model_used,
                provider=provider,
                task=task,
                tokens=response.tokens,
            )
        except AIServiceError as exc:
            status = getattr(exc, "status_code", None)
            latency_ms = int((loop.time() - started) * 1000)
            usage_manager.record_failure(
                provider,
                model,
                task,
                detail=str(exc),
                settings=settings,
                status_code=status,
                fallback=has_fallback,
                latency_ms=latency_ms,
            )
            failures.append(f"{provider}: {exc}")
            logger.warning(
                "AI provider %s model %s failed (%s); trying next free candidate",
                provider,
                model,
                type(exc).__name__,
            )
        except Exception as exc:
            # Unexpected adapter errors must never become fabricated output.
            safe = _redact(f"{type(exc).__name__}: {exc}", settings)
            usage_manager.record_failure(
                provider,
                model,
                task,
                detail=safe,
                settings=settings,
                fallback=has_fallback,
            )
            failures.append(f"{provider}: {safe}")
            logger.warning("Unexpected AI adapter error from %s (%s)", provider, type(exc).__name__)

    raise AIServiceError(_failures_message(settings, failures))


async def chat_json_with_meta(
    system: str,
    user: str,
    *,
    task: str = "job_description_analysis",
    validator: Callable[[dict[str, Any]], None] | None = None,
) -> AIResult:
    """Run one validated AI task and return normalized data plus provider metadata."""
    settings = get_settings()
    ai_policy.enforce_paid_ceiling(settings)
    normalized_task = ai_policy.normalize_task(task)
    routes = ai_policy.resolve_routes(settings)
    if not routes.get(normalized_task):
        raise AIServiceError(_failures_message(settings, []))

    version = str(getattr(settings, "ai_prompt_version", "") or "")
    versioned_system = f"{system}\n\nPrompt version: {version}" if version else system
    messages = [
        {"role": "system", "content": versioned_system},
        {"role": "user", "content": user},
    ]
    key = _cache_key(
        task=normalized_task,
        system=versioned_system,
        user=user,
        settings=settings,
        routes=routes,
    )

    async with _inflight_lock:
        cached = usage_manager.get_cache(key, settings)
        if cached:
            payload = cached["payload"]
            try:
                if validator is not None:
                    validator(payload)
                usage_manager.record_success(
                    str(cached.get("provider") or "unknown"),
                    str(cached.get("model") or "unknown"),
                    normalized_task,
                    latency_ms=0,
                    tokens={},
                    settings=settings,
                    outcome="cache_hit",
                )
                return AIResult(
                    data=payload,
                    model_used=f"{cached.get('model') or 'cached'} (cached)",
                    provider=str(cached.get("provider") or ""),
                    task=normalized_task,
                    cached=True,
                )
            except AIServiceError:
                # Reject bad cache entries and run the request normally.
                pass
        pending = _inflight.get(key)
        leader = pending is None
        if leader:
            pending = asyncio.get_running_loop().create_future()
            _inflight[key] = pending

    if not leader and pending is not None:
        return await asyncio.shield(pending)

    deadline = asyncio.get_running_loop().time() + float(
        getattr(settings, "ai_total_budget_seconds", 25.0) or 25.0
    )
    try:
        result = await _execute(
            messages=messages,
            task=normalized_task,
            settings=settings,
            routes=routes,
            deadline=deadline,
            validator=validator,
        )
        if getattr(settings, "ai_cache_enabled", True):
            usage_manager.put_cache(
                key,
                normalized_task,
                result.provider,
                result.model_used,
                result.data,
                settings,
            )
        if pending is not None and not pending.done():
            pending.set_result(result)
        return result
    except BaseException as exc:
        if pending is not None and not pending.done():
            if isinstance(exc, Exception):
                pending.set_exception(exc)
            else:
                # Leader cancellation/disconnect must wake duplicate waiters with a safe error.
                pending.set_exception(AIServiceError("AI request was cancelled before completion"))
            # Mark the leader's copy as observed; followers still receive the error/result.
            pending.exception()
        raise
    finally:
        _inflight.pop(key, None)


async def chat_json(
    system: str,
    user: str,
    *,
    task: str = "job_description_analysis",
    validator: Callable[[dict[str, Any]], None] | None = None,
) -> tuple[dict[str, Any], str]:
    """Backward-compatible facade returning ``(parsed_json, model_used)``."""
    result = await chat_json_with_meta(system, user, task=task, validator=validator)
    return result.data, result.model_used


def get_ai_status() -> dict[str, Any]:
    """Safe provider-status payload for ``GET /api/ai/status``."""
    return build_ai_status(get_settings())


__all__ = [
    "AIFreePolicyError",
    "AIQuotaExceeded",
    "AIServiceError",
    "AITransientError",
    "AIResult",
    "chat_json",
    "chat_json_with_meta",
    "get_ai_status",
    "_budget_exhausted",
    "_extract_json",
    "_redact",
    "_safe_http_error",
    "_with_retries",
]
