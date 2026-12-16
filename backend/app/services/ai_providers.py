"""Concrete free-only provider adapters with a normalized response shape."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any

import httpx

from . import ai_policy
from .ai_errors import AIFreePolicyError, AIServiceError, AITransientError
from .ai_utils import _safe_http_error, _with_retries

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class ProviderResponse:
    text: str
    model_used: str
    tokens: dict[str, int]


def _timeout(settings: Any, provider: str) -> float:
    value = getattr(settings, f"{provider}_timeout_seconds", 0) or 0
    return float(value or getattr(settings, "ai_timeout_seconds", 20.0) or 20.0)


def _openai_tokens(data: dict[str, Any]) -> dict[str, int]:
    usage = data.get("usage") or {}
    prompt = int(usage.get("prompt_tokens", usage.get("input_tokens", 0)) or 0)
    completion = int(usage.get("completion_tokens", usage.get("output_tokens", 0)) or 0)
    total = int(usage.get("total_tokens", prompt + completion) or 0)
    return {
        "prompt_tokens": prompt,
        "completion_tokens": completion,
        "total_tokens": total,
    }


def _gemini_tokens(data: dict[str, Any]) -> dict[str, int]:
    usage = data.get("usageMetadata") or {}
    prompt = int(usage.get("promptTokenCount", 0) or 0)
    completion = int(usage.get("candidatesTokenCount", 0) or 0)
    total = int(usage.get("totalTokenCount", prompt + completion) or 0)
    return {
        "prompt_tokens": prompt,
        "completion_tokens": completion,
        "total_tokens": total,
    }


def _openai_content(data: dict[str, Any], label: str) -> str:
    try:
        content = data["choices"][0]["message"]["content"]
    except Exception as exc:
        raise AITransientError(f"{label} response missing message content") from exc
    if isinstance(content, list):
        content = "".join(
            str(part.get("text", ""))
            for part in content
            if isinstance(part, dict)
        )
    if not isinstance(content, str) or not content.strip():
        raise AITransientError(f"{label} returned empty content")
    return content


async def _call_openai_compatible(
    messages: list[dict[str, str]],
    *,
    url: str,
    headers: dict[str, str],
    model: str,
    label: str,
    model_used: str,
    settings: Any,
    timeout: float,
    deadline: float | None,
) -> ProviderResponse:
    async def once() -> ProviderResponse:
        payload: dict[str, Any] = {
            "model": model,
            "messages": messages,
            "temperature": float(getattr(settings, "ai_temperature", 0.2) or 0.2),
            "response_format": {"type": "json_object"},
        }
        async with httpx.AsyncClient(timeout=timeout) as client:
            response = await client.post(url, headers=headers, json=payload)
        if response.status_code >= 400:
            raise _safe_http_error(response.status_code, response, settings, label)
        try:
            data = response.json()
        except Exception as exc:
            raise AITransientError(f"{label} returned non-JSON response") from exc
        if not isinstance(data, dict):
            raise AITransientError(f"{label} returned an unexpected response")
        content = _openai_content(data, label)
        reported_model = str(data.get("model") or model)
        if reported_model != model:
            # Never let an upstream router silently substitute a paid model.
            raise AIFreePolicyError(
                f"{label} substituted model '{reported_model}' for approved free model '{model}'."
            )
        return ProviderResponse(
            text=content,
            model_used=model_used,
            tokens=_openai_tokens(data),
        )

    return await _with_retries(
        once,
        attempts=int(getattr(settings, "ai_max_retries", 2) or 2),
        delay_seconds=float(getattr(settings, "ai_retry_delay_seconds", 1.0) or 0.0),
        label=label,
        deadline=deadline,
    )


async def call_gemini(
    messages: list[dict[str, str]],
    model: str,
    settings: Any,
    deadline: float | None = None,
) -> ProviderResponse:
    if not ai_policy.is_free_candidate("gemini", model, settings):
        raise AIFreePolicyError(f"Gemini model '{model}' is not an approved free model.")
    key = str(getattr(settings, "gemini_api_key", "") or "")
    if not key:
        raise AIServiceError("GEMINI_API_KEY is not configured")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    headers = {"Content-Type": "application/json", "x-goog-api-key": key}
    prompt_parts = [
        f"[{message.get('role', 'user')}]\n{message.get('content', '')}"
        for message in messages
    ]

    async def once() -> ProviderResponse:
        payload = {
            "contents": [{"parts": [{"text": "\n\n".join(prompt_parts)}]}],
            "generationConfig": {
                "temperature": float(getattr(settings, "ai_temperature", 0.2) or 0.2),
                "responseMimeType": "application/json",
            },
        }
        async with httpx.AsyncClient(timeout=_timeout(settings, "gemini")) as client:
            response = await client.post(url, headers=headers, json=payload)
        if response.status_code >= 400:
            raise _safe_http_error(response.status_code, response, settings, f"Gemini ({model})")
        try:
            data = response.json()
        except Exception as exc:
            raise AITransientError("Gemini returned non-JSON response") from exc
        candidates = data.get("candidates") or []
        if not candidates:
            feedback = data.get("promptFeedback") or {}
            block = feedback.get("blockReason") if isinstance(feedback, dict) else None
            if block:
                from .ai_utils import _redact

                raise AIServiceError(f"Gemini blocked the request ({_redact(str(block), settings)})")
            raise AITransientError("Gemini returned no candidates")
        parts = (candidates[0].get("content") or {}).get("parts") or []
        text = "".join(
            str(part.get("text", ""))
            for part in parts
            if isinstance(part, dict)
        )
        if not text.strip():
            raise AITransientError("Gemini returned empty content")
        return ProviderResponse(
            text=text,
            model_used=f"gemini/{model}(direct)",
            tokens=_gemini_tokens(data),
        )

    return await _with_retries(
        once,
        attempts=int(getattr(settings, "ai_max_retries", 2) or 2),
        delay_seconds=float(getattr(settings, "ai_retry_delay_seconds", 1.0) or 0.0),
        label=f"Gemini {model}",
        deadline=deadline,
    )


async def call_openrouter(
    messages: list[dict[str, str]],
    model: str,
    settings: Any,
    deadline: float | None = None,
) -> ProviderResponse:
    if not ai_policy.is_free_candidate("openrouter", model, settings):
        raise AIFreePolicyError(f"OpenRouter model '{model}' is not an approved free model.")
    if not ai_policy.provider_configured("openrouter", settings):
        raise AIServiceError("OpenRouter is not configured")
    base = str(getattr(settings, "openrouter_base_url", "https://openrouter.ai/api/v1")).rstrip("/")
    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {getattr(settings, 'openrouter_api_key', '')}",
        "X-Title": "Internship Hunter",
    }
    return await _call_openai_compatible(
        messages,
        url=f"{base}/chat/completions",
        headers=headers,
        model=model,
        label=f"OpenRouter ({model})",
        model_used=f"openrouter/{model}",
        settings=settings,
        timeout=_timeout(settings, "openrouter"),
        deadline=deadline,
    )


async def call_nvidia(
    messages: list[dict[str, str]],
    model: str,
    settings: Any,
    deadline: float | None = None,
) -> ProviderResponse:
    if not ai_policy.is_free_candidate("nvidia", model, settings):
        raise AIFreePolicyError(f"NVIDIA model '{model}' is not an approved free model.")
    if not ai_policy.provider_configured("nvidia", settings):
        raise AIServiceError("NVIDIA free-tier access is not verified or not configured")
    base = str(getattr(settings, "nvidia_base_url", "https://integrate.api.nvidia.com/v1")).rstrip("/")
    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {getattr(settings, 'nvidia_api_key', '')}",
    }
    return await _call_openai_compatible(
        messages,
        url=f"{base}/chat/completions",
        headers=headers,
        model=model,
        label=f"NVIDIA ({model})",
        model_used=f"nvidia/{model}(direct)",
        settings=settings,
        timeout=_timeout(settings, "nvidia"),
        deadline=deadline,
    )


async def call_ollama(
    messages: list[dict[str, str]],
    model: str,
    settings: Any,
    deadline: float | None = None,
) -> ProviderResponse:
    if not ai_policy.is_free_candidate("ollama", model, settings):
        raise AIFreePolicyError(f"Ollama model '{model}' is not an approved free model.")
    if not ai_policy.provider_configured("ollama", settings):
        raise AIServiceError("Ollama is not configured")
    base = str(getattr(settings, "ollama_base_url", "http://127.0.0.1:11434")).rstrip("/")
    return await _call_openai_compatible(
        messages,
        url=f"{base}/v1/chat/completions",
        headers={"Content-Type": "application/json"},
        model=model,
        label=f"Ollama ({model})",
        model_used=f"ollama/{model}(local)",
        settings=settings,
        timeout=_timeout(settings, "ollama"),
        deadline=deadline,
    )


async def call_litellm(
    messages: list[dict[str, str]],
    model: str,
    settings: Any,
    deadline: float | None = None,
) -> ProviderResponse:
    if not ai_policy.is_free_candidate("litellm", model, settings):
        raise AIFreePolicyError(f"LiteLLM model '{model}' is not an approved free model.")
    if not ai_policy.provider_configured("litellm", settings):
        raise AIServiceError("LiteLLM proxy is not configured")
    base = str(getattr(settings, "litellm_base_url", "http://127.0.0.1:4000")).rstrip("/")
    headers = {"Content-Type": "application/json"}
    if getattr(settings, "litellm_master_key", ""):
        headers["Authorization"] = f"Bearer {settings.litellm_master_key}"
    return await _call_openai_compatible(
        messages,
        url=f"{base}/v1/chat/completions",
        headers=headers,
        model=model,
        label=f"LiteLLM ({model})",
        model_used=f"litellm/{model}(proxy)",
        settings=settings,
        timeout=_timeout(settings, "litellm"),
        deadline=deadline,
    )


PROVIDER_CALLS = {
    "gemini": call_gemini,
    "openrouter": call_openrouter,
    "nvidia": call_nvidia,
    "ollama": call_ollama,
    "litellm": call_litellm,
}

__all__ = [
    "ProviderResponse",
    "PROVIDER_CALLS",
    "call_gemini",
    "call_openrouter",
    "call_nvidia",
    "call_ollama",
    "call_litellm",
]
