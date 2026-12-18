"""Central free-tier usage manager: quotas, audit trail, caching and circuits."""

from __future__ import annotations

import json
import logging
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from ..config import Settings, get_settings
from ..db import SessionLocal
from ..models.db_models import (
    AICacheEntry,
    AIProviderState,
    AIUsageDaily,
    AIUsageEvent,
    utcnow,
)
from . import ai_policy
from .ai_errors import AIServiceError
from .ai_utils import _redact

logger = logging.getLogger(__name__)

GLOBAL_KEY = ("*", "*")
LARGE_LIMIT = 1_000_000_000


@dataclass(frozen=True)
class UsageReservation:
    allowed: bool
    reason: str = ""


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)


def _iso(value: datetime | None) -> str | None:
    aware = _aware(value)
    return aware.isoformat() if aware else None


def _day() -> str:
    return _now().date().isoformat()


def _detail(settings: Any, value: Any) -> str:
    return _redact(str(value or ""), settings)[:240]


def _insert_for(db: Any, table: Any) -> Any:
    if db.get_bind().dialect.name == "postgresql":
        return pg_insert(table)
    return sqlite_insert(table)


def _upsert_counter(
    db: Any,
    *,
    day: str,
    provider: str,
    model: str,
    limit: int,
    request_count: int = 0,
    failed_count: int = 0,
    rate_limited_count: int = 0,
    fallback_count: int = 0,
    prompt_tokens: int = 0,
    completion_tokens: int = 0,
    total_tokens: int = 0,
) -> bool:
    """Atomically increment daily counters, failing when the request limit is hit."""
    table = AIUsageDaily.__table__
    values = {
        "day": day,
        "provider": provider,
        "model": model,
        "request_count": request_count,
        "failed_count": failed_count,
        "rate_limited_count": rate_limited_count,
        "fallback_count": fallback_count,
        "prompt_tokens": prompt_tokens,
        "completion_tokens": completion_tokens,
        "total_tokens": total_tokens,
        "estimated_cost_inr": 0.0,
        "updated_at": utcnow(),
    }
    updates: dict[str, Any] = {"updated_at": utcnow()}
    for field in (
        "request_count",
        "failed_count",
        "rate_limited_count",
        "fallback_count",
        "prompt_tokens",
        "completion_tokens",
        "total_tokens",
    ):
        delta = values[field]
        if delta:
            updates[field] = table.c[field] + delta
    where = None
    if request_count:
        where = table.c.request_count + request_count <= max(0, int(limit))
    stmt = _insert_for(db, table).values(**values).on_conflict_do_update(
        index_elements=[table.c.day, table.c.provider, table.c.model],
        set_=updates,
        where=where,
    )
    result = db.execute(stmt)
    return result.rowcount != 0


def _provider_limit(provider: str, settings: Any) -> int:
    if provider == "openrouter":
        return int(getattr(settings, "ai_openrouter_daily_request_limit", 50) or 50)
    return int(getattr(settings, "ai_provider_daily_request_limit", 100) or 100)


class _QuotaDenied(Exception):
    """Internal signal used to roll back a partially applied quota reservation."""


class UsageManager:
    """Reserve and record AI usage without ever permitting paid models."""

    def provider_unavailable_reason(self, provider: str) -> str | None:
        """Return a short reason if rate-limit or circuit-breaker cooldown is active."""
        db = SessionLocal()
        try:
            state = db.get(AIProviderState, provider)
            if state is None:
                return None
            now = _now()
            rate_until = _aware(state.rate_limited_until)
            if rate_until and rate_until > now:
                return "rate-limit cooldown active"
            circuit_until = _aware(state.circuit_open_until)
            if circuit_until and circuit_until > now:
                return "circuit breaker open"
            return None
        except Exception as exc:
            logger.warning("Could not check provider state (%s)", type(exc).__name__)
            return None
        finally:
            db.close()

    def reserve(self, provider: str, model: str, task: str, settings: Any) -> UsageReservation:
        del task  # reserved for future task-level quotas
        day = _day()
        db = SessionLocal()
        try:
            with db.begin():
                token_limit = int(getattr(settings, "ai_daily_token_limit", 0) or 0)
                if token_limit > 0:
                    global_row = db.get(AIUsageDaily, (day, GLOBAL_KEY[0], GLOBAL_KEY[1]))
                    if global_row is not None and int(global_row.total_tokens or 0) >= token_limit:
                        raise _QuotaDenied("Daily AI token limit reached")
                global_limit = int(getattr(settings, "ai_daily_request_limit", 200) or 200)
                if not _upsert_counter(
                    db,
                    day=day,
                    provider=GLOBAL_KEY[0],
                    model=GLOBAL_KEY[1],
                    limit=global_limit,
                    request_count=1,
                ):
                    raise _QuotaDenied("Daily AI request limit reached")
                if not _upsert_counter(
                    db,
                    day=day,
                    provider=provider,
                    model="*",
                    limit=_provider_limit(provider, settings),
                    request_count=1,
                ):
                    raise _QuotaDenied(f"{provider} daily request limit reached")
                _upsert_counter(
                    db,
                    day=day,
                    provider=provider,
                    model=model,
                    limit=LARGE_LIMIT,
                    request_count=1,
                )
            return UsageReservation(True)
        except _QuotaDenied as exc:
            # The transaction rolled back, so a denied request does not consume a quota slot.
            return UsageReservation(False, str(exc))
        except Exception as exc:
            logger.warning("AI usage reservation failed (%s); failing closed", type(exc).__name__)
            return UsageReservation(False, "Usage tracking unavailable")
        finally:
            db.close()

    def _state(self, db: Any, provider: str) -> AIProviderState:
        state = db.get(AIProviderState, provider)
        if state is None:
            state = AIProviderState(provider=provider)
            db.add(state)
        return state

    def record_success(
        self,
        provider: str,
        model: str,
        task: str,
        *,
        latency_ms: int,
        tokens: dict[str, int],
        settings: Any,
        outcome: str = "success",
    ) -> None:
        day = _day()
        prompt = int(tokens.get("prompt_tokens", 0) or 0)
        completion = int(tokens.get("completion_tokens", 0) or 0)
        total = int(tokens.get("total_tokens", prompt + completion) or 0)
        db = SessionLocal()
        try:
            with db.begin():
                for key in (GLOBAL_KEY, (provider, "*"), (provider, model)):
                    _upsert_counter(
                        db,
                        day=day,
                        provider=key[0],
                        model=key[1],
                        limit=LARGE_LIMIT,
                        prompt_tokens=prompt,
                        completion_tokens=completion,
                        total_tokens=total,
                    )
                state = self._state(db, provider)
                state.verified = True
                state.last_success_at = utcnow()
                state.last_success_model = model
                state.last_success_task = task
                state.last_latency_ms = max(0, int(latency_ms))
                state.last_tokens = total
                state.last_error = ""
                state.last_error_at = None
                state.consecutive_failures = 0
                state.circuit_open_until = None
                state.rate_limited_until = None
                state.updated_at = utcnow()
                db.add(
                    AIUsageEvent(
                        task=task,
                        provider=provider,
                        model=model,
                        outcome=outcome,
                        status_code=200 if outcome == "success" else None,
                        latency_ms=max(0, int(latency_ms)),
                        prompt_tokens=prompt,
                        completion_tokens=completion,
                        total_tokens=total,
                        estimated_cost_inr=0.0,
                        detail="verified free-model response" if outcome == "success" else "cache hit",
                    )
                )
        except Exception as exc:
            logger.warning("Could not record AI success (%s)", type(exc).__name__)
        finally:
            db.close()

    def record_failure(
        self,
        provider: str,
        model: str,
        task: str,
        *,
        detail: Any,
        settings: Any,
        status_code: int | None = None,
        fallback: bool = False,
        outcome: str | None = None,
        latency_ms: int = 0,
    ) -> None:
        day = _day()
        rate_limited = status_code == 429
        event_outcome = outcome or ("rate_limit" if rate_limited else "fallback" if fallback else "failure")
        safe_detail = _detail(settings, detail)
        db = SessionLocal()
        try:
            with db.begin():
                for key in (GLOBAL_KEY, (provider, "*"), (provider, model)):
                    _upsert_counter(
                        db,
                        day=day,
                        provider=key[0],
                        model=key[1],
                        limit=LARGE_LIMIT,
                        failed_count=1,
                        rate_limited_count=1 if rate_limited else 0,
                        fallback_count=1 if fallback else 0,
                    )
                state = self._state(db, provider)
                state.consecutive_failures = int(state.consecutive_failures or 0) + 1
                state.last_error_at = utcnow()
                state.last_error = safe_detail
                if rate_limited:
                    state.rate_limited_until = utcnow() + timedelta(seconds=60)
                threshold = max(1, int(getattr(settings, "ai_circuit_failure_threshold", 3) or 3))
                if state.consecutive_failures >= threshold:
                    cooldown = max(30, int(getattr(settings, "ai_circuit_cooldown_seconds", 300) or 300))
                    state.circuit_open_until = utcnow() + timedelta(seconds=cooldown)
                state.updated_at = utcnow()
                db.add(
                    AIUsageEvent(
                        task=task,
                        provider=provider,
                        model=model,
                        outcome=event_outcome,
                        status_code=status_code,
                        latency_ms=max(0, int(latency_ms)),
                        estimated_cost_inr=0.0,
                        detail=safe_detail,
                    )
                )
        except Exception as exc:
            logger.warning("Could not record AI failure (%s)", type(exc).__name__)
        finally:
            db.close()

    def get_cache(self, cache_key: str, settings: Any) -> dict[str, Any] | None:
        if not getattr(settings, "ai_cache_enabled", True):
            return None
        db = SessionLocal()
        try:
            row = db.get(AICacheEntry, cache_key)
            if row is None:
                return None
            expires = _aware(row.expires_at)
            if expires is None or expires <= _now():
                db.delete(row)
                db.commit()
                return None
            payload = json.loads(row.payload_json)
            if not isinstance(payload, dict):
                return None
            row.hit_count = int(row.hit_count or 0) + 1
            db.commit()
            return {"provider": row.provider, "model": row.model, "payload": payload}
        except Exception as exc:
            logger.warning("AI cache read failed (%s)", type(exc).__name__)
            return None
        finally:
            db.close()

    def put_cache(
        self,
        cache_key: str,
        task: str,
        provider: str,
        model: str,
        payload: dict[str, Any],
        settings: Any,
    ) -> None:
        if not getattr(settings, "ai_cache_enabled", True):
            return
        ttl = int(getattr(settings, "ai_cache_ttl_seconds", 3600) or 0)
        if ttl <= 0:
            return
        db = SessionLocal()
        try:
            row = AICacheEntry(
                cache_key=cache_key,
                task=task,
                provider=provider,
                model=model,
                payload_json=json.dumps(payload, ensure_ascii=False, sort_keys=True)[:200000],
                hit_count=0,
                expires_at=_now() + timedelta(seconds=ttl),
            )
            db.merge(row)
            db.commit()
        except Exception as exc:
            logger.warning("AI cache write failed (%s)", type(exc).__name__)
        finally:
            db.close()


def _provider_rows(db: Any, day: str) -> dict[tuple[str, str], AIUsageDaily]:
    rows = db.query(AIUsageDaily).filter(AIUsageDaily.day == day).all()
    return {(row.provider, row.model): row for row in rows}


def build_ai_status(settings: Settings | None = None, routes: dict[str, list[str]] | None = None) -> dict[str, Any]:
    """Build a safe provider-status payload for the API and dashboard."""
    settings = settings or get_settings()
    policy_error = ""
    try:
        ai_policy.enforce_paid_ceiling(settings)
    except AIServiceError as exc:
        policy_error = str(exc)
    if routes is None:
        try:
            routes = ai_policy.resolve_routes(settings)
        except AIServiceError as exc:
            routes = {}
            policy_error = policy_error or str(exc)

    now = _now()
    day = _day()
    usage_error = ""
    states: dict[str, AIProviderState] = {}
    counts: dict[tuple[str, str], AIUsageDaily] = {}
    recent: list[AIUsageEvent] = []
    db = SessionLocal()
    try:
        states = {row.provider: row for row in db.query(AIProviderState).all()}
        counts = _provider_rows(db, day)
        recent = (
            db.query(AIUsageEvent)
            .filter(AIUsageEvent.outcome.in_(["failure", "rate_limit", "policy", "quota_exceeded"]))
            .order_by(AIUsageEvent.created_at.desc())
            .limit(8)
            .all()
        )
    except Exception as exc:
        usage_error = f"usage data unavailable ({type(exc).__name__})"
    finally:
        db.close()

    free_models = ai_policy.free_model_snapshot(settings)
    providers: dict[str, Any] = {}
    for provider in ai_policy.SUPPORTED_PROVIDERS:
        state = states.get(provider)
        configured = ai_policy.provider_configured(provider, settings)
        enabled = configured
        verified = bool(state and state.verified)
        global_row = counts.get(GLOBAL_KEY)
        provider_row = counts.get((provider, "*"))
        used = int(provider_row.request_count if provider_row else 0)
        limit = _provider_limit(provider, settings)
        remaining = max(0, limit - used)
        circuit_until = _aware(state.circuit_open_until) if state else None
        rate_until = _aware(state.rate_limited_until) if state else None
        circuit_open = bool(circuit_until and circuit_until > now)
        rate_limited = bool(rate_until and rate_until > now)

        if not configured:
            label = "unconfigured"
        elif not enabled:
            label = "disabled"
        elif rate_limited:
            label = "rate_limited"
        elif circuit_open:
            label = "circuit_open"
        elif remaining <= 0:
            label = "quota_exceeded"
        elif not verified:
            label = "unverified"
        else:
            label = "available"

        providers[provider] = {
            "configured": configured,
            "enabled": enabled,
            "verified": verified,
            "available": label == "available",
            "state": label,
            "models": free_models.get(provider, []),
            "local_daily": {
                "requests": used,
                "failed": int(provider_row.failed_count if provider_row else 0),
                "remaining": remaining,
                "limit": limit,
            },
            "provider_quota": "not exposed by provider; local safeguard shown",
            "last_success_at": _iso(state.last_success_at) if state else None,
            "last_success_model": (state.last_success_model if state else "") or "",
            "last_success_task": (state.last_success_task if state else "") or "",
            "last_error_at": _iso(state.last_error_at) if state else None,
            "last_error": (state.last_error if state else "") or "",
            "circuit_open_until": _iso(circuit_until),
            "rate_limited_until": _iso(rate_until),
        }

    primary = ""
    fallback = ""
    for candidate in (routes or {}).get("job_description_analysis", []):
        try:
            provider, _model = ai_policy.parse_candidate(candidate)
        except AIServiceError:
            continue
        if providers.get(provider, {}).get("available"):
            if not primary:
                primary = provider
            elif not fallback:
                fallback = provider
                break

    successes = [
        (state, _aware(state.last_success_at))
        for state in states.values()
        if state.last_success_at is not None
    ]
    last_success = None
    if successes:
        state, when = max(successes, key=lambda item: item[1] or _now())
        last_success = {
            "provider": state.provider,
            "model": state.last_success_model,
            "task": state.last_success_task,
            "at": _iso(when),
            "latency_ms": int(state.last_latency_ms or 0),
            "tokens": int(state.last_tokens or 0),
        }

    global_row = counts.get(GLOBAL_KEY)
    usage = {
        "day": day,
        "requests": int(global_row.request_count if global_row else 0),
        "failed": int(global_row.failed_count if global_row else 0),
        "rate_limited": int(global_row.rate_limited_count if global_row else 0),
        "fallbacks": int(global_row.fallback_count if global_row else 0),
        "prompt_tokens": int(global_row.prompt_tokens if global_row else 0),
        "completion_tokens": int(global_row.completion_tokens if global_row else 0),
        "total_tokens": int(global_row.total_tokens if global_row else 0),
        "estimated_cost_inr": 0.0,
        "local_daily_limit": int(getattr(settings, "ai_daily_request_limit", 200) or 200),
    }
    usage["local_daily_remaining"] = max(0, usage["local_daily_limit"] - usage["requests"])

    recent_errors = [
        {
            "provider": row.provider,
            "model": row.model,
            "task": row.task,
            "outcome": row.outcome,
            "status_code": row.status_code,
            "detail": row.detail,
            "at": _iso(row.created_at),
        }
        for row in recent
    ]

    return {
        "primary_provider": primary or "none",
        "fallback_provider": fallback or "none",
        "last_successful_request": last_success,
        "recent_errors": recent_errors,
        "usage": usage,
        "providers": providers,
        "routes": routes or {},
        "free_models": free_models,
        "paid_usage_ceiling_inr": 0.0,
        "prompt_version": getattr(settings, "ai_prompt_version", ""),
        "cache_enabled": bool(getattr(settings, "ai_cache_enabled", True)),
        "policy_error": policy_error,
        "usage_error": usage_error,
        "notes": (
            "OpenCode Zen free-tier chat models are restricted to OpenCode clients and are not integrated. "
            "Provider quotas are not claimed where the provider does not expose them."
        ),
    }
