"""Shared rate limiter for authentication endpoints.

Uses Redis as the preferred shared backing store for cross-instance safety.
Falls back to in-process storage when Redis is unavailable.

Serverless deployments with multiple instances should set AUTH_REDIS_URL
for strict production guarantees. Single-instance deployments work without it.
"""

from __future__ import annotations

import os
import time

# -- Redis setup -----------------------------------------------------------

_REDIS_AVAILABLE = False
_REDIS_CLIENT = None
_KEY_PREFIX = "ih:ratelimit:"


def _rk(key: str) -> str:
    return f"{_KEY_PREFIX}{key}"

_redis_url = (os.environ.get("AUTH_REDIS_URL") or "").strip()
if _redis_url:
    try:
        import redis  # noqa: F811
        import redis.exceptions as redis_exc  # noqa: F811

        _REDIS_CLIENT = redis.from_url(
            _redis_url,
            decode_responses=True,
            protocol=2,
            socket_timeout=5,
            socket_connect_timeout=5,
        )
        _REDIS_AVAILABLE = bool(_REDIS_CLIENT.ping())
    except Exception:  # pragma: no cover
        _REDIS_CLIENT = None
        _REDIS_AVAILABLE = False  # Redis unavailable - in-process fallback will be used


def _is_redis_available() -> bool:
    """Return True if Redis is connected and responsive."""
    if not _REDIS_AVAILABLE or _REDIS_CLIENT is None:  # pragma: no cover
        return False
    try:
        return bool(_REDIS_CLIENT.ping())  # pragma: no cover
    except Exception:  # pragma: no cover
        return False


# -- In-process fallback (always available) -------------------------------

import threading

_LOCK = threading.Lock()
_ATTEMPTS: dict[str, list[float]] = {}


def _prune(key: str, now: float, window_seconds: float) -> list[float]:
    cutoff = now - window_seconds
    items = [stamp for stamp in _ATTEMPTS.get(key, []) if stamp > cutoff]
    if items:
        _ATTEMPTS[key] = items
    else:
        _ATTEMPTS.pop(key, None)
    return items


def _record_in_process(key: str, now: float, window_seconds: float) -> None:
    items = _prune(key, now, window_seconds)
    items.append(now)
    _ATTEMPTS[key] = items


# -- Public API ------------------------------------------------------------

def record_attempt(key: str, *, window_seconds: float) -> None:
    """Record one attempt for the given key.

    Uses Redis when available for cross-instance sharing.
    Falls back to in-process storage when Redis is unavailable.
    """
    if _is_redis_available():  # pragma: no cover - Redis path
        try:
            count = _REDIS_CLIENT.incr(_rk(key))
            if count == 1:
                _REDIS_CLIENT.expire(_rk(key), int(window_seconds) + 10)
            return
        except Exception:  # pragma: no cover
            pass  # fall through to in-process

    _record_in_process(key, time.monotonic(), window_seconds)


def rate_limited(key: str, *, limit: int, window_seconds: float) -> bool:
    """Return True if the key has exceeded the rate limit.

    Uses Redis INCR for atomic counting across instances.
    Falls back to in-process counting when Redis is unavailable.
    """
    if _is_redis_available():  # pragma: no cover - Redis path
        try:
            count = int(_REDIS_CLIENT.get(_rk(key)) or 0)
            return count >= limit
        except Exception:  # pragma: no cover
            pass  # fall through to in-process

    with _LOCK:
        items = _prune(key, time.monotonic(), window_seconds)
        if len(items) >= limit:  # pragma: no cover
            return True
    return False


def retry_after(key: str, *, limit: int, window_seconds: float) -> int | None:
    """Return seconds to wait when the key is over the limit, else None.

    Uses Redis for accurate timing across instances.
    Falls back to in-process calculation when Redis is unavailable.
    """
    if _is_redis_available():  # pragma: no cover - Redis path
        try:
            count_str = _REDIS_CLIENT.get(_rk(key))
            if count_str is None:  # pragma: no cover
                return None
            count_int = int(count_str)
            if count_int < limit:  # pragma: no cover
                return None
            ttl = int(_REDIS_CLIENT.ttl(_rk(key)) or 0)
            return max(1, ttl if ttl > 0 else int(window_seconds))
        except Exception:  # pragma: no cover
            pass  # fall through to in-process

    with _LOCK:
        items = _prune(key, time.monotonic(), window_seconds)
        if len(items) < limit:  # Strictly less than: return None only when under limit
            return None
        oldest = min(items)
        return max(1, int(window_seconds - (time.monotonic() - oldest)) + 1)


def clear(key: str) -> None:  # pragma: no cover - test utility
    """Clear a specific key's bucket.

    Uses Redis when available, otherwise in-process.
    """
    if _is_redis_available():  # pragma: no cover - Redis path
        try:
            _REDIS_CLIENT.delete(_rk(key))
            return
        except Exception:  # pragma: no cover
            pass  # fall through to in-process

    with _LOCK:
        _ATTEMPTS.pop(key, None)


def reset() -> None:  # pragma: no cover - test utility
    """Clear all rate limit buckets.

    Intended for tests only. Uses Redis when available,
    otherwise in-process storage.
    """
    if _is_redis_available():  # pragma: no cover - Redis path
        try:
            keys = list(_REDIS_CLIENT.scan_iter(match=f"{_KEY_PREFIX}*"))
            if keys:
                _REDIS_CLIENT.delete(*keys)
            return
        except Exception:  # pragma: no cover
            pass  # fall through to in-process

    with _LOCK:
        _ATTEMPTS.clear()


# -- Convenience export ----------------------------------------------------

__all__ = [
    "record_attempt",
    "rate_limited",
    "retry_after",
    "clear",
    "reset",
    "_is_redis_available",
]