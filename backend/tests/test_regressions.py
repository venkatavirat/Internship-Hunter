import asyncio
import uuid
from datetime import datetime, timezone
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

# Ensure the shared isolated test DB/app setup from test_api runs first.
from tests.test_api import client as shared_client, CSRFTestClient  # noqa: F401
from app.db import SessionLocal
from app.main import app
from app.models.db_models import AIProviderState, AIUsageDaily, AIUsageEvent
from app.services import ai_service, ai_usage, ai_utils
from app.services.ai_errors import AIServiceError


def _new_user_client() -> TestClient:
    client = CSRFTestClient(app)
    email = f"regression-{uuid.uuid4().hex[:10]}@example.test"
    res = client.post("/api/auth/register", json={"email": email, "password": "test-pass-12345"})
    assert res.status_code == 200, res.text
    return client


def _cleanup_provider_rows(provider: str, day: str | None = None) -> None:
    with SessionLocal() as db:
        if day:
            db.query(AIUsageDaily).filter(AIUsageDaily.provider == provider, AIUsageDaily.day == day).delete(synchronize_session=False)
            db.query(AIUsageDaily).filter(AIUsageDaily.model == "*", AIUsageDaily.provider == "*", AIUsageDaily.day == day).delete(synchronize_session=False)
        else:
            db.query(AIUsageDaily).filter(AIUsageDaily.provider == provider).delete(synchronize_session=False)
        db.query(AIProviderState).filter(AIProviderState.provider == provider).delete(synchronize_session=False)
        db.query(AIUsageEvent).filter(AIUsageEvent.provider == provider).delete(synchronize_session=False)
        db.commit()


def test_retry_exhaustion_preserves_429_status_and_sets_rate_limit_state(monkeypatch):
    calls = 0
    settings = SimpleNamespace(ai_max_retries=2, ai_retry_delay_seconds=0.0)

    async def operation():
        nonlocal calls
        calls += 1
        response = httpx.Response(429, request=httpx.Request("POST", "https://provider.example/chat"))
        raise ai_utils._safe_http_error(429, response, settings, "Gemini")

    async def run_retry():
        with pytest.raises(AIServiceError) as exc_info:
            await ai_utils._with_retries(
                operation,
                attempts=settings.ai_max_retries,
                delay_seconds=settings.ai_retry_delay_seconds,
                label="Gemini",
            )
        return exc_info.value

    error = asyncio.run(run_retry())
    assert calls == 2
    assert getattr(error, "status_code", None) == 429

    provider = f"rateprobe-{uuid.uuid4().hex[:8]}"
    day = "2099-01-01"
    monkeypatch.setattr(ai_usage, "_day", lambda: day)
    try:
        ai_usage.UsageManager().record_failure(
            provider,
            "model",
            "job_description_analysis",
            detail="rate limited",
            settings=settings,
            status_code=getattr(error, "status_code", None),
        )
        with SessionLocal() as db:
            state = db.get(AIProviderState, provider)
            assert state is not None and state.rate_limited_until is not None
            rate_until = state.rate_limited_until
            if rate_until.tzinfo is None:
                rate_until = rate_until.replace(tzinfo=timezone.utc)
            assert rate_until > datetime.now(timezone.utc)
            provider_row = db.get(AIUsageDaily, (day, provider, "*"))
            assert provider_row is not None and provider_row.rate_limited_count == 1
    finally:
        _cleanup_provider_rows(provider, day)


def test_usage_reservation_rolls_back_denied_requests_and_enforces_token_limit(monkeypatch):
    day = "2099-02-02"
    provider = f"quotaprobe-{uuid.uuid4().hex[:8]}"
    monkeypatch.setattr(ai_usage, "_day", lambda: day)
    manager = ai_usage.UsageManager()
    settings = SimpleNamespace(
        ai_daily_request_limit=10,
        ai_provider_daily_request_limit=1,
        ai_daily_token_limit=2_000_000,
    )
    try:
        first = manager.reserve(provider, "model-a", "job_description_analysis", settings)
        assert first.allowed is True
        denied = manager.reserve(provider, "model-b", "job_description_analysis", settings)
        assert denied.allowed is False
        with SessionLocal() as db:
            global_row = db.get(AIUsageDaily, (day, "*", "*"))
            provider_row = db.get(AIUsageDaily, (day, provider, "*"))
            assert global_row is not None and global_row.request_count == 1
            assert provider_row is not None and provider_row.request_count == 1

        # Token budget must block a new request even when request counts are under limit.
        token_settings = SimpleNamespace(
            ai_daily_request_limit=10,
            ai_provider_daily_request_limit=10,
            ai_daily_token_limit=100,
        )
        manager.record_success(
            provider,
            "model-a",
            "job_description_analysis",
            latency_ms=1,
            tokens={"prompt_tokens": 40, "completion_tokens": 60, "total_tokens": 100},
            settings=token_settings,
        )
        token_denied = manager.reserve(provider, "model-a", "job_description_analysis", token_settings)
        assert token_denied.allowed is False
        assert "token limit" in token_denied.reason.lower()
        with SessionLocal() as db:
            provider_row = db.get(AIUsageDaily, (day, provider, "*"))
            assert provider_row is not None and provider_row.request_count == 1
    finally:
        _cleanup_provider_rows(provider, day)


def test_singleflight_follower_recovers_when_leader_is_cancelled(monkeypatch):
    settings = SimpleNamespace(
        ai_paid_usage_ceiling_inr=0.0,
        ai_prompt_version="test",
        ai_cache_enabled=False,
        ai_total_budget_seconds=5.0,
    )
    monkeypatch.setattr(ai_service, "get_settings", lambda: settings)
    started = asyncio.Event()

    async def blocking_execute(**_kwargs):
        started.set()
        await asyncio.Event().wait()

    monkeypatch.setattr(ai_service, "_execute", blocking_execute)

    async def run():
        leader = asyncio.create_task(ai_service.chat_json_with_meta("system", "user"))
        await asyncio.wait_for(started.wait(), timeout=1)
        follower = asyncio.create_task(ai_service.chat_json_with_meta("system", "user"))
        await asyncio.sleep(0.05)
        leader.cancel()
        with pytest.raises(asyncio.CancelledError):
            await leader
        with pytest.raises(AIServiceError):
            await asyncio.wait_for(follower, timeout=1)

    asyncio.run(run())


def test_application_patch_rejects_null_required_fields_without_500():
    client = _new_user_client()
    created = client.post("/api/applications", json={"title": "Probe Intern", "status": "interested"})
    assert created.status_code == 200, created.text
    app_id = created.json()["id"]

    for field in ("title", "status", "company", "follow_up_done"):
        res = client.patch(f"/api/applications/{app_id}", json={field: None})
        assert res.status_code == 422, f"{field}: {res.status_code} {res.text}"

    cleared_score = client.patch(f"/api/applications/{app_id}", json={"match_score": None})
    assert cleared_score.status_code == 200
    assert cleared_score.json()["match_score"] is None
    assert cleared_score.json()["title"] == "Probe Intern"


def test_applied_stats_exclude_non_submitted_applications():
    client = _new_user_client()
    created = client.post("/api/applications", json={"title": "Not Applied Yet", "status": "interested"})
    assert created.status_code == 200
    stats = client.get("/api/applications/stats").json()
    assert stats["applied_this_week"] == 0
    assert stats["applied_this_month"] == 0

    app_id = created.json()["id"]
    patched = client.patch(f"/api/applications/{app_id}", json={"status": "applied"})
    assert patched.status_code == 200
    assert patched.json()["applied_date"] == datetime.now(timezone.utc).date().isoformat()
    stats = client.get("/api/applications/stats").json()
    assert stats["applied_this_week"] == 1
    assert stats["applied_this_month"] == 1
