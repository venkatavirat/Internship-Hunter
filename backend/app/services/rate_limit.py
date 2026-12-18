"""Small in-process sliding-window rate limiter for authentication endpoints.

This protects a single server process from password guessing and rapid account
creation. Serverless deployments can run multiple instances, so a shared
store such as Redis or the primary database should replace this for stricter
production guarantees.
"""

from __future__ import annotations

import threading
import time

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


def retry_after(key: str, *, limit: int, window_seconds: float) -> int | None:
    """Return seconds to wait when the key is over the limit, else None."""
    now = time.monotonic()
    with _LOCK:
        items = _prune(key, now, window_seconds)
        if len(items) < limit:
            return None
        oldest = min(items)
        return max(1, int(window_seconds - (now - oldest)) + 1)


def record_attempt(key: str, *, window_seconds: float) -> None:
    now = time.monotonic()
    with _LOCK:
        items = _prune(key, now, window_seconds)
        items.append(now)
        _ATTEMPTS[key] = items


def clear(key: str) -> None:
    with _LOCK:
        _ATTEMPTS.pop(key, None)


def reset() -> None:
    """Clear all buckets. Intended for tests only."""
    with _LOCK:
        _ATTEMPTS.clear()
