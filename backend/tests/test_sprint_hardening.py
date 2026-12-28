import asyncio
import uuid
from types import SimpleNamespace

from fastapi.testclient import TestClient

from tests.test_api import client as shared_client, CSRFTestClient  # noqa: F401  (initializes test DB)
from app.db import SessionLocal, init_db
from app.main import app
from app.models.db_models import AutomationQueueItem, AutomationRun, AutomationSettings
from app.services import automation_service, rate_limit


def _new_user(prefix: str):
    client = CSRFTestClient(app)
    email = f"{prefix}-{uuid.uuid4().hex[:10]}@example.test"
    res = client.post("/api/auth/register", json={"email": email, "password": "test-pass-12345"})
    assert res.status_code == 200, res.text
    return client, res.json()["user"]["id"], email


def _unique_job(user_tag: str):
    return SimpleNamespace(
        id=f"job-{user_tag}",
        source="remotive",
        title=f"Backend Intern {user_tag}",
        company=f"Company {user_tag}",
        location="Remote",
        url=f"https://example.com/sprint-{user_tag}",
        description="Python backend internship.",
        tags=["Python"],
        posted_at="",
        job_type="internship",
    )


def test_scheduled_discovery_processes_all_users_with_isolation(monkeypatch):
    settings = SimpleNamespace(
        automation_secret="sprint-scheduler-secret",
        app_access_user="",
        app_access_password="",
    )
    monkeypatch.setattr("app.auth.get_settings", lambda: settings)
    headers = {"X-Automation-Secret": settings.automation_secret}

    # Disable any settings left by earlier tests so only our users are active.
    with SessionLocal() as db:
        for row in db.query(AutomationSettings).all():
            row.enabled = False
            row.paused = False
            row.emergency_stop = False
            row.schedule_frequency = "manual"
            db.add(row)
        db.commit()

    alice, alice_id, _ = _new_user("sprint-alice")
    bob, bob_id, _ = _new_user("sprint-bob")
    for client, query in ((alice, "alice query"), (bob, "bob query")):
        assert client.put("/api/profile", json={"name": "User", "skills": "Python", "interests": "backend"}).status_code == 200
        res = client.put(
            "/api/automation/settings",
            json={
                "enabled": True,
                "paused": False,
                "emergency_stop": False,
                "min_match_score": 0,
                "daily_limit": 5,
                "mode": "manual_review_only",
                "schedule_frequency": "daily",
                "default_query": query,
            },
        )
        assert res.status_code == 200, res.text

    searches = []

    async def fake_search(query, limit):
        searches.append((query, limit))
        tag = "alice" if "alice" in query else "bob"
        return ([_unique_job(tag)], [])

    async def fake_analyze(**kwargs):
        return SimpleNamespace(
            suitability=SimpleNamespace(score=95, verdict="strong", gaps=[]),
            model_dump=lambda: {"suitability": {"score": 95}},
        )

    monkeypatch.setattr("app.services.automation_service.search_jobs_detailed", fake_search)
    monkeypatch.setattr("app.services.automation_service.analyze_job", fake_analyze)

    anon = CSRFTestClient(app)
    res = anon.post("/api/automation/run", json={"query": "", "limit": 2}, headers=headers)
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["run"]["kind"] == "scheduled"
    assert body["run"]["submitted"] == 0
    assert body["run"]["status"] == "completed"
    assert {r["user_id"] if "user_id" in r else None for r in body["runs"]} >= {None, alice_id} or len(body["runs"]) >= 2
    assert "alice query" in [q for q, _ in searches]
    assert "bob query" in [q for q, _ in searches]

    with SessionLocal() as db:
        alice_runs = db.query(AutomationRun).filter(AutomationRun.user_id == alice_id, AutomationRun.kind == "scheduled").all()
        bob_runs = db.query(AutomationRun).filter(AutomationRun.user_id == bob_id, AutomationRun.kind == "scheduled").all()
        assert alice_runs and alice_runs[-1].status == "completed"
        assert bob_runs and bob_runs[-1].status == "completed"
        alice_items = db.query(AutomationQueueItem).filter(AutomationQueueItem.user_id == alice_id).all()
        bob_items = db.query(AutomationQueueItem).filter(AutomationQueueItem.user_id == bob_id).all()
        assert [i.url for i in alice_items] == ["https://example.com/sprint-alice"]
        assert [i.url for i in bob_items] == ["https://example.com/sprint-bob"]
        assert alice_runs[-1].submitted == 0 and bob_runs[-1].submitted == 0


def test_scheduled_discovery_isolates_one_user_failure(monkeypatch):
    settings = SimpleNamespace(
        automation_secret="sprint-scheduler-secret",
        app_access_user="",
        app_access_password="",
    )
    monkeypatch.setattr("app.auth.get_settings", lambda: settings)
    headers = {"X-Automation-Secret": settings.automation_secret}

    alice, alice_id, _ = _new_user("fail-alice")
    bob, bob_id, _ = _new_user("fail-bob")
    for client, query in ((alice, "alice fail query"), (bob, "bob success query")):
        assert client.put("/api/automation/settings", json={
            "enabled": True, "paused": False, "emergency_stop": False,
            "min_match_score": 0, "daily_limit": 5, "mode": "manual_review_only",
            "schedule_frequency": "daily", "default_query": query,
        }).status_code == 200

    original = automation_service.run_discovery_and_automation

    async def flaky(db, *, query, limit, kind="manual", user_id=None):
        if user_id == alice_id:
            raise RuntimeError("simulated failure")
        return await original(db, query=query, limit=limit, kind=kind, user_id=user_id)

    async def fake_search(query, limit):
        return ([_unique_job("bobfail")], [])

    async def fake_analyze(**kwargs):
        return SimpleNamespace(
            suitability=SimpleNamespace(score=90, verdict="strong", gaps=[]),
            model_dump=lambda: {"suitability": {"score": 90}},
        )

    monkeypatch.setattr(automation_service, "run_discovery_and_automation", flaky)
    monkeypatch.setattr(automation_service, "search_jobs_detailed", fake_search)
    monkeypatch.setattr(automation_service, "analyze_job", fake_analyze)

    res = CSRFTestClient(app).post("/api/automation/run", json={"query": "", "limit": 1}, headers=headers)
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["run"]["submitted"] == 0
    with SessionLocal() as db:
        failed = db.query(AutomationRun).filter(AutomationRun.user_id == alice_id, AutomationRun.kind == "scheduled").order_by(AutomationRun.id.desc()).first()
        succeeded = db.query(AutomationRun).filter(AutomationRun.user_id == bob_id, AutomationRun.kind == "scheduled").order_by(AutomationRun.id.desc()).first()
        assert failed is not None and failed.status == "failed"
        assert succeeded is not None and succeeded.status == "completed"


def test_login_rate_limiting_and_success_reset():
    rate_limit.reset()
    client, _user_id, email = _new_user("ratelimit")
    try:
        for _ in range(8):
            res = client.post("/api/auth/login", json={"email": email, "password": "wrong-password"})
            assert res.status_code == 401
        blocked = client.post("/api/auth/login", json={"email": email, "password": "wrong-password"})
        assert blocked.status_code == 429
        assert blocked.headers.get("retry-after")
        # Even the correct password is blocked until the window expires.
        blocked_correct = client.post("/api/auth/login", json={"email": email, "password": "test-pass-12345"})
        assert blocked_correct.status_code == 429
    finally:
        rate_limit.reset()
    ok = client.post("/api/auth/login", json={"email": email, "password": "test-pass-12345"})
    assert ok.status_code == 200


def test_init_db_is_repeatable_and_retains_data():
    with SessionLocal() as db:
        before = db.query(AutomationRun).count()
    init_db()
    init_db()
    with SessionLocal() as db:
        assert db.query(AutomationRun).count() >= before
