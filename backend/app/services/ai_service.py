import asyncio
import json
import logging
from functools import partial
from pathlib import Path
from typing import Any, Awaitable, Callable

import httpx
from sqlalchemy.engine import make_url

from ..config import Settings, get_settings

logger = logging.getLogger(__name__)

RETRYABLE_STATUS = {408, 409, 429, 500, 502, 503, 504}


class AIServiceError(RuntimeError):
    """Safe, user-facing AI error. Messages never contain secrets or raw provider bodies."""


class AITransientError(AIServiceError):
    """Internal marker for retryable provider failures."""


def _redact(text: str, settings: Settings) -> str:
    """Redact configured secrets from any text before it can be logged or returned."""
    clean = str(text)
    for secret in (settings.gemini_api_key, settings.litellm_master_key, settings.nvidia_api_key):
        if secret:
            clean = clean.replace(secret, "[REDACTED]")
    # Remove anything that looks like a key from raw provider text.
    import re

    clean = re.sub(r"(AIza[0-9A-Za-z\-_]{10,})", "[REDACTED_KEY]", clean)
    clean = re.sub(r"(nvapi-[0-9A-Za-z\-_]{10,})", "[REDACTED_KEY]", clean)
    clean = re.sub(r"(sk-[0-9A-Za-z\-_]{10,})", "[REDACTED_KEY]", clean)
    clean = " ".join(clean.split())
    return clean[:240]


def _safe_http_error(status: int, response: httpx.Response, settings: Settings, provider: str) -> AIServiceError:
    """Build a sanitized error from an HTTP response without echoing raw bodies."""
    detail = ""
    try:
        payload = response.json()
        if isinstance(payload, dict):
            err = payload.get("error")
            if isinstance(err, dict):
                detail = str(err.get("message") or "")
            elif isinstance(err, str):
                detail = err
            detail = detail or str(payload.get("message") or "")
    except Exception:
        detail = ""
    msg = _redact(detail or f"HTTP {status}", settings)
    err_cls = AITransientError if status in RETRYABLE_STATUS else AIServiceError
    return err_cls(f"{provider} error ({status}): {msg}")


def _extract_json(text: str) -> dict[str, Any]:
    """Best-effort extraction of a JSON object from model output."""
    text = text.strip()
    if not text:
        raise AITransientError("Empty AI response")
    try:
        obj = json.loads(text)
        if isinstance(obj, dict):
            return obj
    except Exception:
        pass
    if "```" in text:
        for part in text.split("```"):
            part = part.strip()
            if part.startswith("json"):
                part = part[4:].strip()
            try:
                obj = json.loads(part)
                if isinstance(obj, dict):
                    return obj
            except Exception:
                continue
    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end != -1 and end > start:
        try:
            obj = json.loads(text[start : end + 1])
            if isinstance(obj, dict):
                return obj
        except Exception:
            pass
    raise AITransientError("AI response was not valid JSON")


def _budget_exhausted(deadline: float | None) -> bool:
    return deadline is not None and asyncio.get_running_loop().time() >= deadline


async def _with_retries(
    operation: Callable[[], Awaitable[tuple[str, str]]],
    *,
    attempts: int,
    delay_seconds: float,
    label: str,
    deadline: float | None = None,
) -> tuple[str, str]:
    """Retry transient failures with backoff, bounded by the overall request budget."""
    attempts = max(1, attempts)
    last: Exception | None = None
    for index in range(attempts):
        if _budget_exhausted(deadline):
            raise AIServiceError(f"{label} exceeded the request budget")
        try:
            return await operation()
        except (AITransientError, httpx.TimeoutException, httpx.TransportError) as exc:
            if isinstance(exc, AITransientError):
                last = exc
            elif isinstance(exc, httpx.TimeoutException):
                last = AITransientError(f"timeout ({type(exc).__name__})")
            else:
                last = AITransientError(f"network error ({type(exc).__name__})")
            if index + 1 >= attempts:
                raise AIServiceError(f"{label} failed after {attempts} attempt(s): {last}") from exc
            wait = delay_seconds * (2**index)
            if deadline is not None and asyncio.get_running_loop().time() + wait >= deadline:
                raise AIServiceError(f"{label} request budget reached before retry") from exc
            logger.warning("%s transient failure (%s), retrying in %.1fs", label, type(exc).__name__, wait)
            await asyncio.sleep(wait)
    # Defensive fallback; loop always returns or raises.
    raise AIServiceError(f"{label} failed: {type(last).__name__ if last else 'unknown error'}")


async def _call_litellm_once(messages: list[dict[str, str]]) -> tuple[str, str]:
    settings = get_settings()
    url = settings.litellm_base_url.rstrip("/") + "/v1/chat/completions"
    headers = {"Content-Type": "application/json"}
    if settings.litellm_master_key:
        headers["Authorization"] = f"Bearer {settings.litellm_master_key}"
    payload: dict[str, Any] = {
        "model": settings.litellm_model,
        "messages": messages,
        "temperature": 0.2,
        "response_format": {"type": "json_object"},
    }
    async with httpx.AsyncClient(timeout=settings.ai_timeout_seconds) as client:
        resp = await client.post(url, headers=headers, json=payload)
        if resp.status_code >= 400:
            raise _safe_http_error(resp.status_code, resp, settings, "LiteLLM proxy")
        try:
            data = resp.json()
        except Exception as exc:
            raise AITransientError("LiteLLM proxy returned non-JSON response") from exc
    try:
        content = data["choices"][0]["message"]["content"] or ""
    except Exception as exc:
        raise AITransientError("LiteLLM proxy response missing message content") from exc
    model_used = str(data.get("model") or settings.litellm_model)
    return content, model_used


async def _call_litellm_provider(
    messages: list[dict[str, str]],
    *,
    deadline: float | None = None,
) -> tuple[dict[str, Any], str]:
    settings = get_settings()
    content, model_used = await _with_retries(
        partial(_call_litellm_once, messages),
        attempts=settings.ai_max_retries,
        delay_seconds=settings.ai_retry_delay_seconds,
        label="LiteLLM proxy",
        deadline=deadline,
    )
    return _extract_json(content), model_used


async def _call_gemini_once(messages: list[dict[str, str]], model: str) -> tuple[str, str]:
    settings = get_settings()
    if not settings.gemini_api_key:
        raise AIServiceError("GEMINI_API_KEY is not configured")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    # Use the header form so keys never appear in URLs, proxy logs, or access logs.
    headers = {
        "Content-Type": "application/json",
        "x-goog-api-key": settings.gemini_api_key,
    }
    prompt_parts = []
    for message in messages:
        role = message.get("role", "user")
        prompt_parts.append(f"[{role}]\n{message.get('content', '')}")
    payload = {
        "contents": [{"parts": [{"text": "\n\n".join(prompt_parts)}]}],
        "generationConfig": {
            "temperature": 0.2,
            "responseMimeType": "application/json",
        },
    }
    async with httpx.AsyncClient(timeout=settings.ai_timeout_seconds) as client:
        resp = await client.post(url, headers=headers, json=payload)
        if resp.status_code >= 400:
            raise _safe_http_error(resp.status_code, resp, settings, f"Gemini ({model})")
        try:
            data = resp.json()
        except Exception as exc:
            raise AITransientError("Gemini returned non-JSON response") from exc
    candidates = data.get("candidates") or []
    if not candidates:
        reason = data.get("promptFeedback") or {}
        block = reason.get("blockReason") if isinstance(reason, dict) else None
        if block:
            raise AIServiceError(f"Gemini blocked the request ({_redact(str(block), settings)})")
        raise AITransientError("Gemini returned no candidates")
    parts = (candidates[0].get("content") or {}).get("parts") or []
    text = "".join(str(part.get("text", "")) for part in parts if isinstance(part, dict))
    return text, f"gemini/{model}(direct)"


async def _call_gemini_provider(
    messages: list[dict[str, str]],
    *,
    deadline: float | None = None,
) -> tuple[dict[str, Any], str]:
    settings = get_settings()
    models = [settings.gemini_model]
    models.extend(m.strip() for m in settings.gemini_fallback_models.split(",") if m.strip())
    # Deduplicate while preserving order.
    models = list(dict.fromkeys(models))
    last_error: AIServiceError | None = None
    for model in models:
        if _budget_exhausted(deadline):
            raise AIServiceError("Gemini request budget exceeded")
        try:
            content, model_used = await _with_retries(
                partial(_call_gemini_once, messages, model),
                attempts=settings.ai_max_retries,
                delay_seconds=settings.ai_retry_delay_seconds,
                label=f"Gemini {model}",
                deadline=deadline,
            )
            return _extract_json(content), model_used
        except AIServiceError as exc:
            last_error = exc
            logger.warning("Gemini model %s unavailable (%s), trying next free model", model, type(exc).__name__)
    raise last_error or AIServiceError("No Gemini models configured")


async def _call_nvidia_once(messages: list[dict[str, str]], model: str) -> tuple[str, str]:
    settings = get_settings()
    if not settings.nvidia_api_key:
        raise AIServiceError("NVIDIA_API_KEY is not configured")
    url = settings.nvidia_base_url.rstrip("/") + "/chat/completions"
    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {settings.nvidia_api_key}",
    }
    payload: dict[str, Any] = {
        "model": model,
        "messages": messages,
        "temperature": 0.2,
        "response_format": {"type": "json_object"},
    }
    async with httpx.AsyncClient(timeout=settings.ai_timeout_seconds) as client:
        resp = await client.post(url, headers=headers, json=payload)
        if resp.status_code >= 400:
            raise _safe_http_error(resp.status_code, resp, settings, f"NVIDIA ({model})")
        try:
            data = resp.json()
        except Exception as exc:
            raise AITransientError("NVIDIA returned non-JSON response") from exc
    try:
        content = data["choices"][0]["message"]["content"] or ""
    except Exception as exc:
        raise AITransientError("NVIDIA response missing message content") from exc
    return content, f"nvidia/{model}(direct)"


async def _call_nvidia_provider(
    messages: list[dict[str, str]],
    *,
    deadline: float | None = None,
) -> tuple[dict[str, Any], str]:
    settings = get_settings()
    models = [settings.nvidia_model]
    models.extend(m.strip() for m in settings.nvidia_fallback_models.split(",") if m.strip())
    models = list(dict.fromkeys(models))
    last_error: AIServiceError | None = None
    for model in models:
        if _budget_exhausted(deadline):
            raise AIServiceError("NVIDIA request budget exceeded")
        try:
            content, model_used = await _with_retries(
                partial(_call_nvidia_once, messages, model),
                attempts=settings.ai_max_retries,
                delay_seconds=settings.ai_retry_delay_seconds,
                label=f"NVIDIA {model}",
                deadline=deadline,
            )
            return _extract_json(content), model_used
        except AIServiceError as exc:
            last_error = exc
            logger.warning("NVIDIA model %s unavailable (%s), trying next model", model, type(exc).__name__)
    raise last_error or AIServiceError("No NVIDIA models configured")


async def chat_json(system: str, user: str) -> tuple[dict[str, Any], str]:
    """Call configured AI providers and return a parsed JSON object plus model_used."""
    settings = get_settings()
    messages = [
        {"role": "system", "content": system},
        {"role": "user", "content": user},
    ]
    budget_seconds = getattr(settings, "ai_total_budget_seconds", 50.0)
    deadline = asyncio.get_running_loop().time() + budget_seconds
    gemini = partial(_call_gemini_provider, deadline=deadline)
    nvidia = partial(_call_nvidia_provider, deadline=deadline)
    litellm = partial(_call_litellm_provider, deadline=deadline)

    providers: list[tuple[str, Callable[[list[dict[str, str]]], Awaitable[tuple[dict[str, Any], str]]]]] = []
    if settings.ai_provider_mode == "gemini":
        if settings.gemini_api_key:
            providers.append(("gemini", gemini))
        if settings.nvidia_api_key:
            providers.append(("nvidia", nvidia))
        if settings.litellm_enabled:
            providers.append(("litellm", litellm))
    elif settings.ai_provider_mode == "nvidia":
        if settings.nvidia_api_key:
            providers.append(("nvidia", nvidia))
        if settings.gemini_api_key:
            providers.append(("gemini", gemini))
        if settings.litellm_enabled:
            providers.append(("litellm", litellm))
    elif settings.ai_provider_mode == "litellm":
        if settings.litellm_enabled:
            providers.append(("litellm", litellm))
        if settings.gemini_api_key:
            providers.append(("gemini", gemini))
        if settings.nvidia_api_key:
            providers.append(("nvidia", nvidia))
    else:  # auto
        if settings.gemini_api_key:
            providers.append(("gemini", gemini))
        if settings.nvidia_api_key:
            providers.append(("nvidia", nvidia))
        if settings.litellm_enabled:
            providers.append(("litellm", litellm))

    if not providers:
        raise AIServiceError(
            "AI is not configured. Set GEMINI_API_KEY or NVIDIA_API_KEY, or enable a LiteLLM proxy."
        )

    failures: list[str] = []
    for name, provider in providers:
        try:
            return await provider(messages)
        except AIServiceError as exc:
            failures.append(f"{name}: {exc}")
            logger.warning("AI provider %s failed (%s), trying next provider", name, type(exc).__name__)
    raise AIServiceError("AI unavailable. " + " | ".join(failures))
