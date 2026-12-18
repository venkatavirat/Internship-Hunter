"""Shared primitives for provider calls: redaction, JSON parsing and retries."""

import asyncio
import json
import logging
import re
from typing import Any, Awaitable, Callable

import httpx

from .ai_errors import AIServiceError, AITransientError

logger = logging.getLogger(__name__)

RETRYABLE_STATUS = {408, 409, 425, 429, 500, 502, 503, 504}


def _secret_values(settings: Any) -> tuple[str, ...]:
    names = (
        "gemini_api_key",
        "openrouter_api_key",
        "nvidia_api_key",
        "litellm_master_key",
    )
    return tuple(str(getattr(settings, name, "") or "") for name in names)


def _redact(text: str, settings: Any) -> str:
    """Redact configured secrets and key-like strings before logging or returning."""
    clean = str(text)
    for secret in _secret_values(settings):
        if secret:
            clean = clean.replace(secret, "[REDACTED]")
    clean = re.sub(r"(AIza[0-9A-Za-z\-_]{10,})", "[REDACTED_KEY]", clean)
    clean = re.sub(r"(nvapi-[0-9A-Za-z\-_]{10,})", "[REDACTED_KEY]", clean)
    clean = re.sub(r"(sk-[0-9A-Za-z\-_]{10,})", "[REDACTED_KEY]", clean)
    clean = re.sub(r"(Bearer\s+)[^\s]+", r"\1[REDACTED]", clean, flags=re.IGNORECASE)
    clean = " ".join(clean.split())
    return clean[:240]


def _safe_http_error(
    status: int,
    response: httpx.Response,
    settings: Any,
    provider: str,
) -> AIServiceError:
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
    exc = err_cls(f"{provider} error ({status}): {msg}")
    # Used by the usage manager to mark rate limits and open short circuits.
    exc.status_code = status  # type: ignore[attr-defined]
    return exc


def _extract_json(text: str) -> dict[str, Any]:
    """Parse a JSON object from a model response, including fenced/embedded JSON."""
    text = (text or "").strip()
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
            if part.lower().startswith("json"):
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
    operation: Callable[[], Awaitable[Any]],
    *,
    attempts: int,
    delay_seconds: float,
    label: str,
    deadline: float | None = None,
) -> Any:
    """Retry transient failures with exponential backoff inside a request budget."""
    attempts = max(1, attempts)
    last: Exception | None = None

    def _final_error(message: str, cause: Exception | None) -> AIServiceError:
        error = AIServiceError(message)
        status_code = getattr(cause, "status_code", None)
        if status_code is not None:
            # Preserve HTTP status (for example 429) so callers can apply rate-limit cooldowns.
            error.status_code = status_code  # type: ignore[attr-defined]
        return error

    for index in range(attempts):
        if _budget_exhausted(deadline):
            raise AIServiceError(f"{label} exceeded the request budget")
        try:
            return await operation()
        except AITransientError as exc:
            last = exc
        except httpx.TimeoutException as exc:
            last = AITransientError(f"timeout ({type(exc).__name__})")
        except httpx.TransportError as exc:
            last = AITransientError(f"network error ({type(exc).__name__})")
        if index + 1 >= attempts:
            raise _final_error(f"{label} failed after {attempts} attempt(s): {last}", last) from last
        wait = max(0.0, delay_seconds) * (2**index)
        if deadline is not None and asyncio.get_running_loop().time() + wait >= deadline:
            raise _final_error(f"{label} request budget reached before retry", last) from last
        logger.warning("%s transient failure (%s), retrying in %.1fs", label, type(last).__name__, wait)
        await asyncio.sleep(wait)
    raise _final_error(f"{label} failed: {type(last).__name__ if last else 'unknown error'}", last)
