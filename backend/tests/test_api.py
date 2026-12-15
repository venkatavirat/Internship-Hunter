import asyncio
import base64
import os
from pathlib import Path
from types import SimpleNamespace

# Use an isolated test DB before importing the app.
os.environ["DATABASE_URL"] = "sqlite:///./test_internship_hunter.db"
Path("./test_internship_hunter.db").unlink(missing_ok=True)

from fastapi.testclient import TestClient
from sqlalchemy import make_url

import app.db as db_module
from app.db import _configured_database_url, _normalize_db_url, configure_engine, init_db
from app.main import app
from app.models.schemas import AnalyzeResponse, ResumeAssistResponse
from app.services import ai_service, job_service


configure_engine(os.environ["DATABASE_URL"])
init_db()
client = TestClient(app)


def test_database_url_prefers_explicit_value_then_pooled_postgres():
    settings = SimpleNamespace(
        database_url="sqlite:///fallback.db",
        postgres_url="postgresql://pooled.example/db",
        model_fields_set=set(),
    )
    assert _configured_database_url(settings) == "postgresql://pooled.example/db"

    settings.model_fields_set = {"database_url"}
    assert _configured_database_url(settings) == "sqlite:///fallback.db"


def test_database_url_drops_vendor_only_query_markers():
    normalized = _normalize_db_url(
        "postgresql://user:pass@host.example/db?sslmode=require&supa=base-pooler.x"
    )
    parsed = make_url(normalized)
    assert parsed.get_backend_name() == "postgresql"
    assert parsed.get_driver_name() == "psycopg"
    assert parsed.query == {"sslmode": "require"}


def test_postgres_engine_disables_prepared_statements(monkeypatch):
    captured = {}

    def fake_create_engine(url, **kwargs):
        captured["url"] = url
        captured["kwargs"] = kwargs
        return object()

    monkeypatch.setattr(db_module, "create_engine", fake_create_engine)
    db_module._make_engine("postgresql://user:pass@host.example/db")
    assert captured["kwargs"]["connect_args"] == {"prepare_threshold": None}
    assert captured["kwargs"]["pool_pre_ping"] is True


def test_health():
    r = client.get("/api/health")
    assert r.status_code == 200
    data = r.json()
    assert data["status"] == "ok"
    assert isinstance(data["ai_configured"], bool)
    assert data["ai_mode"] in {"gemini_direct", "litellm_proxy", "none"}
    assert "ai_provider_mode" in data
    assert "litellm_enabled" in data


def test_optional_basic_auth_protects_data_routes(monkeypatch):
    monkeypatch.setattr(
        "app.auth.get_settings",
        lambda: SimpleNamespace(app_access_user="e2e", app_access_password="fake-password-123456"),
    )
    token = base64.b64encode(b"e2e:fake-password-123456").decode()

    assert client.get("/api/health").status_code == 200
    assert client.get("/api/profile").status_code == 401
    bad = base64.b64encode(b"e2e:wrong").decode()
    assert client.get("/api/profile", headers={"Authorization": f"Basic {bad}"}).status_code == 401
    ok = client.get("/api/profile", headers={"Authorization": f"Basic {token}"})
    assert ok.status_code == 200
    assert "fake-password-123456" not in ok.text


def test_health_does_not_expose_keys(monkeypatch):
    fake_key = "fake-secret-do-not-appear-1234567890"
    monkeypatch.setattr(
        "app.routers.health.get_settings",
        lambda: SimpleNamespace(
            app_name="Test",
            app_env="test",
            gemini_api_key=fake_key,
            litellm_enabled=False,
            litellm_master_key="fake-proxy-key-1234567890",
            ai_provider_mode="gemini",
        ),
    )
    r = client.get("/api/health")
    assert r.status_code == 200
    assert fake_key not in r.text
    assert "fake-proxy-key" not in r.text


def test_profile_round_trip_and_validation():
    payload = {
        "name": "Test User",
        "email": "test@example.com",
        "location": "Remote",
        "education": "BSc CS",
        "skills": "python, react, sql",
        "interests": "backend, ml",
        "resume_text": "Built APIs with FastAPI.",
    }
    r = client.put("/api/profile", json=payload)
    assert r.status_code == 200
    assert r.json()["name"] == "Test User"

    r2 = client.get("/api/profile")
    assert r2.status_code == 200
    assert r2.json()["email"] == "test@example.com"
    assert r2.json()["resume_text"] == "Built APIs with FastAPI."

    r3 = client.put("/api/profile", json={"resume_text": "x" * 50001})
    assert r3.status_code == 422


def test_application_crud():
    create = {
        "title": "Software Intern",
        "company": "Acme",
        "location": "Remote",
        "url": "https://example.com/job",
        "status": "saved",
        "notes": "looks good",
        "source": "remotive",
        "job_id": "abc123",
    }
    r = client.post("/api/applications", json=create)
    assert r.status_code == 200
    app = r.json()
    assert app["title"] == "Software Intern"
    app_id = app["id"]

    r = client.get("/api/applications")
    assert r.status_code == 200
    assert any(a["id"] == app_id for a in r.json())

    r = client.patch(f"/api/applications/{app_id}", json={"status": "applied", "notes": "applied today"})
    assert r.status_code == 200
    assert r.json()["status"] == "applied"
    assert r.json()["notes"] == "applied today"

    r = client.patch(f"/api/applications/{app_id}", json={"match_score": 81})
    assert r.status_code == 200
    assert r.json()["match_score"] == 81

    r = client.delete(f"/api/applications/{app_id}")
    assert r.status_code == 200
    assert r.json() == {"deleted": True, "id": app_id}
    assert client.get(f"/api/applications/{app_id}").status_code == 404


def test_application_validation():
    assert client.post("/api/applications", json={"title": ""}).status_code == 422
    assert client.post("/api/applications", json={"title": "Intern", "status": "unknown"}).status_code == 422
    assert client.post("/api/applications", json={"title": "Intern", "match_score": 101}).status_code == 422


def test_jobs_search_normalizes(monkeypatch):
    async def fake_detailed_search(query, limit=20):
        return [
            job_service.JobOut(
                id="1",
                source="remotive",
                title="Backend Intern",
                company="X",
                location="Remote",
                url="https://example.com",
                description="Python and APIs",
                tags=["python"],
                posted_at="",
                job_type="internship",
            )
        ], ["Remotive is temporarily unavailable; results may be incomplete."]

    monkeypatch.setattr("app.routers.jobs.search_jobs_detailed", fake_detailed_search)
    r = client.get("/api/jobs/search", params={"q": "python intern", "limit": 5})
    assert r.status_code == 200
    data = r.json()
    assert data["query"] == "python intern"
    assert data["count"] == 1
    assert data["results"][0]["title"] == "Backend Intern"
    assert len(data["warnings"]) == 1

    assert client.get("/api/jobs/search", params={"q": ""}).status_code == 422


def _analysis_fixture() -> AnalyzeResponse:
    return AnalyzeResponse(
        analysis={
            "role_title": "Backend Intern",
            "seniority": "intern",
            "required_skills": ["Python", "APIs"],
            "preferred_skills": ["Docker"],
            "responsibilities": ["Build APIs"],
            "keywords": ["python", "fastapi"],
            "summary": "Backend internship role.",
        },
        suitability={
            "score": 72,
            "verdict": "good match",
            "strengths": ["Python experience"],
            "gaps": ["Docker"],
            "recommendations": ["Build a small Dockerized API"],
            "skill_gap_analysis": [
                {"skill": "Python", "status": "matched", "suggestion": "Highlight projects"},
                {"skill": "Docker", "status": "missing", "suggestion": "Learn basics"},
            ],
        },
        model_used="test-model",
        warning="",
    )


def test_analyze_returns_normalized_result(monkeypatch):
    async def fake(**kwargs):
        return _analysis_fixture()

    monkeypatch.setattr("app.routers.analyze.analyze_job", fake)
    r = client.post(
        "/api/analyze",
        json={
            "job_description": "We need a Python intern to build APIs and work with Docker.",
            "resume_text": "I have built Python APIs.",
            "skills": "Python, SQL",
            "interests": "backend",
        },
    )
    assert r.status_code == 200
    data = r.json()
    assert data["suitability"]["score"] == 72
    assert data["suitability"]["skill_gap_analysis"][1]["status"] == "missing"
    assert data["analysis"]["role_title"] == "Backend Intern"
    assert data["model_used"] == "test-model"


def test_analyze_validation_and_ai_error(monkeypatch):
    short = client.post("/api/analyze", json={"job_description": "too short"})
    assert short.status_code == 422

    async def failing(**kwargs):
        raise ai_service.AIServiceError("AI unavailable (safe test error)")

    monkeypatch.setattr("app.routers.analyze.analyze_job", failing)
    r = client.post(
        "/api/analyze",
        json={"job_description": "A sufficiently long Python internship job description."},
    )
    assert r.status_code == 503
    assert "safe test error" in r.json()["detail"]


def test_resume_assist_returns_normalized_result(monkeypatch):
    async def fake(payload):
        return ResumeAssistResponse(
            tailored_summary="Python developer with API project experience.",
            suggested_bullets=["Built a FastAPI service."],
            keywords_to_add=["Python", "APIs"],
            formatting_tips=["Use one-page layout."],
            model_used="test-model",
        )

    monkeypatch.setattr("app.routers.resume.assist_resume", fake)
    r = client.post(
        "/api/resume/assist",
        json={
            "job_description": "We need a Python intern to build APIs and work with SQL.",
            "resume_text": "I built a Python API for a class project and used SQL.",
            "target_role": "Backend Intern",
        },
    )
    assert r.status_code == 200
    data = r.json()
    assert data["tailored_summary"].startswith("Python developer")
    assert data["suggested_bullets"] == ["Built a FastAPI service."]
    assert data["keywords_to_add"] == ["Python", "APIs"]
    assert data["model_used"] == "test-model"
    assert "Do not add claims" in data["caution"]


def test_resume_assist_validation_and_ai_error(monkeypatch):
    assert client.post("/api/resume/assist", json={"job_description": "short", "resume_text": "short"}).status_code == 422

    async def failing(payload):
        raise ai_service.AIServiceError("AI unavailable (safe resume error)")

    monkeypatch.setattr("app.routers.resume.assist_resume", failing)
    r = client.post(
        "/api/resume/assist",
        json={
            "job_description": "A sufficiently long Python internship job description.",
            "resume_text": "A sufficiently long resume text describing Python projects and APIs.",
        },
    )
    assert r.status_code == 503
    assert "safe resume error" in r.json()["detail"]


def test_resume_extract_txt():
    r = client.post(
        "/api/resume/extract",
        files={"file": ("resume.txt", b"Jane Doe\nPython developer\nBuilt APIs with FastAPI.", "text/plain")},
    )
    assert r.status_code == 200
    data = r.json()
    assert data["filename"] == "resume.txt"
    assert "Jane Doe" in data["text"]
    assert data["characters"] > 20


def test_resume_extract_rejects_empty_and_unsupported():
    r = client.post("/api/resume/extract", files={"file": ("empty.txt", b"", "text/plain")})
    assert r.status_code == 400
    r = client.post("/api/resume/extract", files={"file": ("resume.exe", b"MZ", "application/octet-stream")})
    assert r.status_code == 400


def test_json_extraction_handles_fenced_and_plain():
    plain = ai_service._extract_json('{"status":"ok"}')
    assert plain["status"] == "ok"
    fenced = ai_service._extract_json('```json\n{"status":"ok"}\n```')
    assert fenced["status"] == "ok"


async def test_retry_helper_retries_transient_failure():
    calls = 0

    async def flaky():
        nonlocal calls
        calls += 1
        if calls == 1:
            raise ai_service.AITransientError("temporary")
        return "{}", "model"

    result = await ai_service._with_retries(
        flaky,
        attempts=2,
        delay_seconds=0,
        label="test",
    )
    assert result[0] == "{}"
    assert calls == 2


def test_redaction_removes_keys():
    settings = SimpleNamespace(
        gemini_api_key="fake-gemini-secret-1234567890",
        litellm_master_key="fake-master-secret-1234567890",
        nvidia_api_key="fake-nvidia-secret-1234567890",
    )
    raw = "key=fake-gemini-secret-1234567890 another=fake-master-secret-1234567890 nvidia=fake-nvidia-secret-1234567890 provider-token-abcdefghijklmnop"
    clean = ai_service._redact(raw, settings)
    assert "fake-gemini-secret" not in clean
    assert "fake-master-secret" not in clean
    assert "fake-nvidia-secret" not in clean
    assert "[REDACTED]" in clean


def test_chat_json_reports_missing_provider(monkeypatch):
    monkeypatch.setattr(
        ai_service,
        "get_settings",
        lambda: SimpleNamespace(
            ai_provider_mode="gemini",
            gemini_api_key="",
            nvidia_api_key="",
            litellm_enabled=False,
            litellm_base_url="http://127.0.0.1:4000",
            litellm_model="internship-hunter",
            litellm_master_key="",
            gemini_model="gemini-3.5-flash-lite",
            gemini_fallback_models="",
            nvidia_model="meta/llama-3.1-8b-instruct",
            nvidia_fallback_models="",
            nvidia_base_url="https://integrate.api.nvidia.com/v1",
            ai_timeout_seconds=1,
            ai_max_retries=1,
            ai_retry_delay_seconds=0,
            ai_total_budget_seconds=1,
        ),
    )
    try:
        asyncio.run(ai_service.chat_json("system", "user"))
        raise AssertionError("Expected AIServiceError")
    except ai_service.AIServiceError as exc:
        assert "not configured" in str(exc)


# Live AI test: opt-in so normal CI runs stay offline/free-quota-safe.
# Run with: RUN_LIVE_AI_TESTS=1 python -m pytest -q -k live_gemini
if os.getenv("RUN_LIVE_AI_TESTS") == "1":

    def test_live_gemini_structured_json():
        async def call():
            return await ai_service.chat_json(
                'Reply with ONLY this JSON object: {"status":"ok","source":"gemini"}',
                "Return the requested JSON object.",
            )

        data, model = asyncio.run(call())
        assert data.get("status") == "ok"
        assert data.get("source") == "gemini"
        assert "gemini" in model.lower()


def test_automation_status_and_settings():
    response = client.get('/api/automation/status')
    assert response.status_code == 200
    body = response.json()
    assert 'settings' in body
    assert 'counts' in body

    payload = body['settings']
    payload['enabled'] = True
    payload['daily_limit'] = 3
    payload['min_match_score'] = 55
    payload['mode'] = 'manual_review_only'
    response = client.put('/api/automation/settings', json=payload)
    assert response.status_code == 200
    saved = response.json()
    assert saved['enabled'] is True
    assert saved['daily_limit'] == 3
    assert saved['min_match_score'] == 55


def test_automation_run_queues_manual_review(monkeypatch):
    async def fake_search(_query: str, limit: int = 20):
        return ([
            SimpleNamespace(
                id='job1',
                source='remotive',
                title='Software Intern',
                company='Acme',
                location='Remote',
                url='https://example.com/job1',
                description='Python internship role',
                tags=['python'],
                posted_at='',
                job_type='internship',
            )
        ], [])

    class FakeAnalysis:
        def model_dump(self):
            return {'suitability': {'score': 90, 'verdict': 'strong match', 'gaps': []}}
        class suitability:
            score = 90
            verdict = 'strong match'
            gaps = []

    async def fake_analyze(**kwargs):
        # return object with attributes used by service
        from types import SimpleNamespace
        return SimpleNamespace(suitability=SimpleNamespace(score=90, verdict='strong match', gaps=[]), model_dump=lambda: {'suitability': {'score': 90}})

    monkeypatch.setattr('app.services.automation_service.search_jobs_detailed', fake_search)
    monkeypatch.setattr('app.services.automation_service.analyze_job', fake_analyze)

    # enable automation
    status = client.get('/api/automation/status').json()
    settings = status['settings']
    settings['enabled'] = True
    settings['min_match_score'] = 0
    settings['mode'] = 'manual_review_only'
    client.put('/api/automation/settings', json=settings)

    response = client.post('/api/automation/run', json={'query': 'intern', 'limit': 5})
    assert response.status_code == 200
    body = response.json()
    assert body['run']['status'] == 'completed'
    assert body['run']['discovered'] == 1

    apps = client.get('/api/applications').json()
    assert any(a['url'] == 'https://example.com/job1' for a in apps)
