import asyncio
import base64
import os
import time
from pathlib import Path
from types import SimpleNamespace

# Use an isolated test DB before importing the app.
os.environ["DATABASE_URL"] = "sqlite:///./test_internship_hunter.db"
Path("./test_internship_hunter.db").unlink(missing_ok=True)

from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import make_url
import httpx

import app.db as db_module
from app.db import _configured_database_url, _normalize_db_url, configure_engine, init_db
from app.main import app
from app.models.schemas import AnalyzeResponse, ResumeAssistResponse, ResumeVersionOut, SkillGapItem, SuitabilityResult
from app.services import ai_policy, ai_service, ai_usage, job_service
from app.models.schemas import JobSourceStatusOut
import app.routers.jobs as jobs_router
from app.services.job_sources.arbeitnow import normalize_arbeitnow
from app.services.job_sources.common import fetch_json, normalize_url
from app.services.job_sources.jobicy import normalize_jobicy
from app.services.job_sources.remotive import normalize_remotive
from app.services.ai_errors import AIFreePolicyError


configure_engine(os.environ["DATABASE_URL"])
init_db()
class CSRFTestClient(TestClient):
    """TestClient subclass that automatically includes CSRF tokens in state-changing requests."""
    def _get_csrf_token(self) -> str:
        try:
            res = self.get('/api/csrf-token')
            if res.status_code == 200:
                return res.json().get('csrf_token', '')
        except Exception:
            pass
        return ''

    def _add_csrf_headers(self, kwargs: dict) -> dict:
        kwargs = dict(kwargs)
        headers = dict(kwargs.get('headers') or {})
        token = self._get_csrf_token()
        if token:
            headers['X-CSRF-Token'] = token
        kwargs['headers'] = headers
        return kwargs

    def post(self, *args, **kwargs):
        url = args[0] if args else kwargs.get('url', '')
        # Skip CSRF for login/register (session establishment); require CSRF for all other state-changing requests including logout
        if isinstance(url, str) and not (url.startswith('/api/auth/login') or url.startswith('/api/auth/register')):
            kwargs = self._add_csrf_headers(kwargs)
        return super().post(*args, **kwargs)

    def put(self, *args, **kwargs):
        kwargs = self._add_csrf_headers(kwargs)
        return super().put(*args, **kwargs)

    def patch(self, *args, **kwargs):
        kwargs = self._add_csrf_headers(kwargs)
        return super().patch(*args, **kwargs)

    def delete(self, *args, **kwargs):
        kwargs = self._add_csrf_headers(kwargs)
        return super().delete(*args, **kwargs)


client = CSRFTestClient(app)


def _register_or_login(test_client: TestClient, email: str, password: str) -> dict:
    res = test_client.post("/api/auth/register", json={"email": email, "password": password})
    if res.status_code == 409:
        res = test_client.post("/api/auth/login", json={"email": email, "password": password})
    assert res.status_code == 200, res.text
    return res.json()["user"]


_register_or_login(client, "primary@example.test", "test-pass-12345")


def test_restored_schema_contracts_keep_feature_one_and_two_fields_and_validation():
    version = ResumeVersionOut(
        id=1,
        profile_id=1,
        kind="uploaded",
        label="Master resume",
        source_filename="resume.txt",
        resume_text="Python developer",
    )
    assert version.profile_id == 1
    assert version.kind == "uploaded"

    try:
        SuitabilityResult(score=101)
    except ValidationError:
        pass
    else:
        raise AssertionError("Suitability scores must remain bounded to 0-100.")

    try:
        SkillGapItem(skill="Python", status="unknown")
    except ValidationError:
        pass
    else:
        raise AssertionError("Skill gap status must remain within its documented values.")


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
    assert data["ai_mode"] in {
        "gemini_direct",
        "gemini_unverified",
        "openrouter_free",
        "nvidia_direct",
        "litellm_proxy",
        "none",
    }
    assert data["ai_status"] in {"verified", "unverified", "none"}
    assert "ai_provider_mode" in data
    assert "litellm_enabled" in data
    assert "primary_provider" in data


def test_optional_basic_auth_protects_data_routes(monkeypatch):
    anon = CSRFTestClient(app)
    monkeypatch.setattr(
        "app.auth.get_settings",
        lambda: SimpleNamespace(app_access_user="e2e", app_access_password="fake-password-123456"),
    )
    token = base64.b64encode(b"e2e:fake-password-123456").decode()

    assert anon.get("/api/health").status_code == 200
    assert anon.get("/api/profile").status_code == 401
    bad = base64.b64encode(b"e2e:wrong").decode()
    assert anon.get("/api/profile", headers={"Authorization": f"Basic {bad}"}).status_code == 401
    ok = anon.get("/api/profile", headers={"Authorization": f"Basic {token}"})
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
    created_at = app["created_at"]
    initial_updated_at = app["updated_at"]

    # Duplicate URL should not create a second tracker record.
    r_dup = client.post("/api/applications", json={**create, "notes": "duplicate attempt"})
    assert r_dup.status_code == 200
    assert r_dup.json()["id"] == app_id

    r = client.get("/api/applications")
    assert r.status_code == 200
    assert len([item for item in r.json() if item["url"] == create["url"]]) == 1
    assert any(a["id"] == app_id for a in r.json())

    time.sleep(0.002)
    r = client.patch(
        f"/api/applications/{app_id}",
        json={
            "title": "Backend Intern",
            "company": "New Acme",
            "location": "Bengaluru",
            "url": "https://example.com/backend-intern",
        },
    )
    assert r.status_code == 200
    assert r.json()["title"] == "Backend Intern"
    assert r.json()["company"] == "New Acme"
    assert r.json()["location"] == "Bengaluru"
    assert r.json()["url"] == "https://example.com/backend-intern"
    assert r.json()["created_at"] == created_at
    assert r.json()["updated_at"] != initial_updated_at

    other = client.post("/api/applications", json={**create, "url": "https://example.com/other"})
    assert other.status_code == 200
    duplicate_edit = client.patch(
        f"/api/applications/{app_id}",
        json={"url": "https://example.com/other"},
    )
    assert duplicate_edit.status_code == 409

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


def test_public_source_normalizers_handle_representative_payloads():
    remotive = normalize_remotive({
        "id": 101,
        "title": "Backend Intern",
        "company_name": "Acme",
        "url": "https://example.com/role?utm_source=test",
        "candidate_required_location": "Remote - Worldwide",
        "description": "<p>Build Python APIs.</p>",
        "tags": ["Python", "API"],
        "job_type": "full_time",
        "salary": "",
        "publication_date": "2026-01-01",
    })
    assert remotive["source"] == "remotive"
    assert remotive["work_mode"] == "remote"
    assert remotive["url"] == normalize_url("https://example.com/role")
    assert "Python" in remotive["required_skills"]

    arbeitnow = normalize_arbeitnow({
        "slug": "backend-intern",
        "title": "Backend Intern",
        "company_name": "Acme",
        "url": "https://example.com/arbeitnow",
        "location": "Berlin",
        "remote": False,
        "description": "Use Java and SQL.",
        "tags": ["Java"],
        "job_types": ["Internship"],
        "created_at": "2026-01-02",
    })
    assert arbeitnow["country"] == ""
    assert arbeitnow["category"] == "internship"
    assert arbeitnow["work_mode"] == "unknown"

    jobicy = normalize_jobicy({
        "id": 55,
        "jobTitle": "Data Analyst Intern",
        "companyName": "Data Co",
        "jobUrl": "https://example.com/jobicy",
        "jobGeo": "Remote",
        "jobIndustry": ["Data"],
        "jobType": ["Internship"],
        "jobDescription": "Use SQL and Excel.",
        "pubDate": "2026-01-03",
    })
    assert jobicy["source"] == "jobicy"
    assert jobicy["work_mode"] == "remote"
    assert jobicy["category"] == "internship"


def test_fetch_json_isolates_rate_limit_and_invalid_json():
    async def run():
        def handler(request):
            if "rate" in str(request.url):
                return httpx.Response(429, headers={"Retry-After": "120"})
            return httpx.Response(200, content=b"not-json", headers={"content-type": "text/plain"})

        transport = httpx.MockTransport(handler)
        async with httpx.AsyncClient(transport=transport) as http:
            data, warning = await fetch_json(http, "Remotive", "https://example.com/rate")
            assert data is None
            assert "429" not in warning
            assert "rate-limited" in warning
            assert "Retry after 120" in warning

            data, warning = await fetch_json(http, "Arbeitnow", "https://example.com/json")
            assert data is None
            assert "invalid JSON" in warning

    asyncio.run(run())


def test_jobs_search_persists_and_normalizes(monkeypatch):
    async def fake_discover(db, *, query, limit, location="", country="", source=""):
        jobs = [
            {
                "external_id": "1",
                "source": "remotive",
                "title": "Backend Intern",
                "company": "X",
                "location": "Remote, India",
                "country": "India",
                "work_mode": "remote",
                "url": "https://example.com/jobs/1",
                "application_url": "https://example.com/jobs/1",
                "description": "Python and APIs",
                "tags": ["python"],
                "required_skills": ["python"],
                "salary_text": "",
                "posted_at": "2026-01-01",
                "job_type": "internship",
                "category": "internship",
                "dedupe_key": "url::https://example.com/jobs/1",
            }
        ]
        created, fresh_keys = job_service._upsert_jobs(db, jobs)
        db.commit()
        return (
            created,
            ["Remotive is temporarily unavailable; results may be incomplete."],
            [JobSourceStatusOut(source="remotive", status="partial", result_count=1, warning="Remotive is temporarily unavailable")],
            fresh_keys,
        )

    monkeypatch.setattr(jobs_router, "discover_and_store_jobs_with_status", fake_discover)
    r = client.get("/api/jobs/search", params={"q": "python intern", "limit": 5})
    assert r.status_code == 200
    data = r.json()
    assert data["query"] == "python intern"
    assert data["count"] == 1
    assert data["total"] == 1
    assert data["results"][0]["title"] == "Backend Intern"
    assert data["results"][0]["country"] == "India"
    assert data["results"][0]["work_mode"] == "remote"
    assert len(data["warnings"]) == 1

    # persisted: second call without discover should still return stored row
    r2 = client.get("/api/jobs/search", params={"q": "python intern", "limit": 5, "discover": "false"})
    assert r2.status_code == 200
    assert r2.json()["total"] == 1

    assert client.get("/api/jobs/search", params={"q": ""}).status_code == 200


def test_jobs_filters_saved_search_and_detail(monkeypatch):
    async def fake_discover(db, *, query, limit, location="", country="", source=""):
        jobs = [
            {
                "external_id": "r1", "source": "remotive", "title": "Backend Intern unique2", "company": "Acme",
                "location": "Berlin", "country": "Germany", "work_mode": "onsite", "url": "https://example.com/r1",
                "application_url": "https://example.com/r1", "description": "Python APIs unique2", "tags": ["python"],
                "required_skills": ["python"], "salary_text": "", "posted_at": "2026-01-01", "job_type": "internship", "category": "internship",
                "dedupe_key": "url::https://example.com/r1",
            },
            {
                "external_id": "a1", "source": "arbeitnow", "title": "Frontend Intern unique2", "company": "Beta",
                "location": "Remote", "country": "", "work_mode": "remote", "url": "https://example.com/a1",
                "application_url": "https://example.com/a1", "description": "React UI unique2", "tags": ["react"],
                "required_skills": ["react"], "salary_text": "", "posted_at": "2026-01-02", "job_type": "internship", "category": "internship",
                "dedupe_key": "url::https://example.com/a1",
            },
        ]
        created, fresh_keys = job_service._upsert_jobs(db, jobs)
        db.commit()
        return (
            created,
            [],
            [JobSourceStatusOut(source="remotive", status="available", result_count=2)],
            fresh_keys,
        )

    monkeypatch.setattr(jobs_router, "discover_and_store_jobs_with_status", fake_discover)
    r = client.get("/api/jobs/search", params={"q": "unique2", "limit": 10})
    assert r.status_code == 200
    data = r.json()
    assert data["total"] == 2
    assert data["count"] == 2

    # filter by work_mode
    r_remote = client.get("/api/jobs/search", params={"q": "unique2", "discover": "false", "work_mode": "remote"})
    assert r_remote.status_code == 200
    rd = r_remote.json()
    assert rd["total"] == 1
    assert rd["results"][0]["source"] == "arbeitnow"

    # detail
    db_id = data["results"][0]["db_id"]
    detail = client.get(f"/api/jobs/{db_id}")
    assert detail.status_code == 200
    assert detail.json()["db_id"] == db_id

    # saved searches CRUD
    c = client.post("/api/saved-searches", json={"name": "Remote interns", "query": "unique2", "filters": {"work_mode": "remote"}})
    assert c.status_code == 200
    sid = c.json()["id"]
    lst = client.get("/api/saved-searches")
    assert lst.status_code == 200
    assert any(x["id"] == sid for x in lst.json())
    u = client.put(f"/api/saved-searches/{sid}", json={"name": "Remote React interns", "query": "react intern", "filters": {"work_mode": "remote"}})
    assert u.status_code == 200
    assert u.json()["name"] == "Remote React interns"
    d = client.delete(f"/api/saved-searches/{sid}")
    assert d.status_code == 200
    lst2 = client.get("/api/saved-searches")
    assert all(x["id"] != sid for x in lst2.json())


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

def test_ai_status_endpoint_shape_and_no_secrets(monkeypatch):
    fake_key = "fake-openrouter-secret-999999"
    monkeypatch.setattr(
        ai_service,
        "get_settings",
        lambda: SimpleNamespace(
            ai_provider_mode="auto",
            ai_paid_usage_ceiling_inr=0.0,
            ai_daily_request_limit=200,
            ai_provider_daily_request_limit=100,
            ai_openrouter_daily_request_limit=50,
            ai_cache_enabled=True,
            ai_cache_ttl_seconds=3600,
            ai_circuit_failure_threshold=3,
            ai_circuit_cooldown_seconds=300,
            ai_prompt_version="test-v1",
            ai_task_routes_json="",
            gemini_api_key="",
            gemini_model="gemini-3.5-flash-lite",
            gemini_fallback_models="",
            gemini_free_models="gemini-3.5-flash-lite",
            openrouter_api_key=fake_key,
            openrouter_enabled=True,
            openrouter_model="meta/muse-ember-1.1:free",
            openrouter_free_models="meta/muse-ember-1.1:free",
            openrouter_base_url="https://openrouter.ai/api/v1",
            nvidia_api_key="",
            nvidia_enabled=False,
            nvidia_free_tier_confirmed=False,
            nvidia_model="meta/llama-3.1-8b-instruct",
            nvidia_fallback_models="",
            nvidia_free_models="meta/llama-3.1-8b-instruct",
            ollama_enabled=False,
            ollama_base_url="http://127.0.0.1:11434",
            ollama_model="",
            ollama_free_models="",
            litellm_enabled=False,
            litellm_base_url="http://127.0.0.1:4000",
            litellm_model="internship-hunter",
            litellm_master_key="",
            litellm_free_models="",
        ),
    )
    r = client.get("/api/ai/status")
    assert r.status_code == 200
    data = r.json()
    assert data["paid_usage_ceiling_inr"] == 0.0
    assert "providers" in data and "gemini" in data["providers"]
    assert "openrouter" in data["providers"]
    assert data["providers"]["openrouter"]["configured"] is True
    assert data["providers"]["openrouter"]["available"] is False  # never verified by key presence
    assert "routes" in data
    assert fake_key not in r.text


def test_free_policy_rejects_paid_or_unknown_model():
    settings = SimpleNamespace(
        gemini_free_models="gemini-3.5-flash-lite",
        openrouter_free_models="meta/muse-ember-1.1:free",
        nvidia_free_models="",
        ollama_free_models="",
        litellm_free_models="",
    )
    try:
        ai_policy.validate_candidate("openrouter", "openai/gpt-4o", settings)
        raise AssertionError("expected rejection")
    except AIFreePolicyError as exc:
        msg = str(exc).lower()
        assert "not an approved free model" in msg or "not in the free allowlist" in msg

    try:
        ai_policy.validate_candidate("gemini", "gemini-1.5-pro", settings)
        raise AssertionError("expected rejection")
    except AIFreePolicyError:
        pass


def test_openrouter_catalog_rejects_non_free(monkeypatch):
    settings = SimpleNamespace(
        openrouter_base_url="https://openrouter.ai/api/v1",
        openrouter_api_key="",
        ai_openrouter_catalog_ttl_seconds=3600,
        openrouter_free_models="meta/muse-ember-1.1:free",
    )
    monkeypatch.setitem(
        ai_policy._openrouter_catalog_cache,
        settings.openrouter_base_url,
        (
            time.monotonic(),
            {"meta/muse-ember-1.1:free"},
            "not listed as a zero-priced structured-output free model",
        ),
    )
    ok, _ = asyncio.run(ai_policy.verify_openrouter_model("meta/muse-ember-1.1:free", settings))
    assert ok is True
    bad, reason = asyncio.run(ai_policy.verify_openrouter_model("openai/gpt-4o", settings))
    assert bad is False
    assert "free" in reason.lower()

def test_chat_json_falls_back_to_verified_free_provider(monkeypatch):
    settings = SimpleNamespace(
        ai_provider_mode="auto",
        ai_paid_usage_ceiling_inr=0.0,
        ai_daily_request_limit=200,
        ai_provider_daily_request_limit=100,
        ai_openrouter_daily_request_limit=50,
        ai_cache_enabled=False,
        ai_cache_ttl_seconds=0,
        ai_circuit_failure_threshold=3,
        ai_circuit_cooldown_seconds=300,
        ai_prompt_version="test-v1",
        ai_task_routes_json='{"job_description_analysis":["gemini/gemini-3.5-flash-lite","openrouter/meta/muse-ember-1.1:free"]}',
        ai_total_budget_seconds=5,
        ai_max_retries=1,
        ai_retry_delay_seconds=0,
        gemini_api_key="g",
        gemini_model="gemini-3.5-flash-lite",
        gemini_fallback_models="",
        gemini_free_models="gemini-3.5-flash-lite",
        gemini_timeout_seconds=1,
        openrouter_api_key="o",
        openrouter_enabled=True,
        openrouter_model="meta/muse-ember-1.1:free",
        openrouter_free_models="meta/muse-ember-1.1:free",
        openrouter_base_url="https://openrouter.ai/api/v1",
        openrouter_timeout_seconds=1,
        nvidia_api_key="",
        nvidia_enabled=False,
        nvidia_free_tier_confirmed=False,
        nvidia_model="",
        nvidia_fallback_models="",
        nvidia_free_models="",
        ollama_enabled=False,
        ollama_base_url="http://127.0.0.1:11434",
        ollama_model="",
        ollama_free_models="",
        litellm_enabled=False,
        litellm_base_url="http://127.0.0.1:4000",
        litellm_model="",
        litellm_master_key="",
        litellm_free_models="",
    )
    monkeypatch.setattr(ai_service, "get_settings", lambda: settings)
    monkeypatch.setattr(ai_service.usage_manager, "reserve", lambda *a, **k: ai_usage.UsageReservation(True))
    monkeypatch.setattr(ai_service.usage_manager, "record_failure", lambda *a, **k: None)
    monkeypatch.setattr(ai_service.usage_manager, "record_success", lambda *a, **k: None)
    monkeypatch.setattr(ai_service.usage_manager, "get_cache", lambda *a, **k: None)
    monkeypatch.setattr(ai_service.usage_manager, "put_cache", lambda *a, **k: None)

    async def fail_gemini(*args, **kwargs):
        raise ai_service.AITransientError("temporary gemini failure")
    async def ok_openrouter(*args, **kwargs):
        return ai_service.ai_providers.ProviderResponse(text='{"ok":true}', model_used="meta/muse-ember-1.1:free", tokens={"prompt_tokens":1,"completion_tokens":1,"total_tokens":2})
    async def verify_openrouter(model, s):
        return True, ""

    monkeypatch.setattr(ai_service.ai_providers, "call_gemini", fail_gemini)
    monkeypatch.setattr(ai_service.ai_providers, "call_openrouter", ok_openrouter)
    monkeypatch.setattr(ai_service.ai_policy, "verify_openrouter_model", verify_openrouter)

    data, model = asyncio.run(ai_service.chat_json("system", "user", task="job_description_analysis"))
    assert data["ok"] is True
    assert "muse-ember" in model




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
    assert {
        'enabled', 'paused', 'emergency_stop', 'daily_limit', 'min_match_score',
        'allowed_locations', 'allowed_roles', 'excluded_companies', 'mode',
    }.issubset(body['settings'])
    assert 'human' in body['worker_note'].lower()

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
    assert saved['mode'] == 'manual_review_only'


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
    assert body['run']['submitted'] == 0
    assert body['run']['queued'] == 1

    apps = client.get('/api/applications').json()
    queued = next(a for a in apps if a['url'] == 'https://example.com/job1')
    assert queued['status'] in {'queued', 'manual_review'}
    assert queued['notes'].startswith('Queued by automation.')


def test_scheduled_automation_requires_secret_and_obeys_pause_and_disabled_settings(monkeypatch):
    anon = CSRFTestClient(app)
    settings = SimpleNamespace(
        automation_secret='test-scheduler-secret',
        app_access_user='dashboard-user',
        app_access_password='test-dashboard-password',
    )
    monkeypatch.setattr('app.auth.get_settings', lambda: settings)
    dashboard_token = base64.b64encode(b'dashboard-user:test-dashboard-password').decode()
    dashboard_headers = {'Authorization': f'Basic {dashboard_token}'}
    scheduler_headers = {'X-Automation-Secret': settings.automation_secret}
    payload = {
        'enabled': True,
        'paused': False,
        'emergency_stop': False,
        'daily_limit': 5,
        'min_match_score': 0,
        'allowed_locations': '',
        'allowed_roles': '',
        'excluded_companies': '',
        'mode': 'manual_review_only',
    }

    # Isolate this single-user test from settings created by earlier tests.
    from app.db import SessionLocal as _SessionLocal
    from app.models.db_models import AutomationSettings as _AutomationSettings
    with _SessionLocal() as _db:
        for _row in _db.query(_AutomationSettings).all():
            _row.enabled = False
            _row.paused = False
            _row.emergency_stop = False
            _row.schedule_frequency = 'manual'
            _db.add(_row)
        _db.commit()

    assert anon.get('/api/automation/status', headers=scheduler_headers).status_code == 401
    assert anon.post('/api/automation/run', json={'query': 'intern', 'limit': 1}).status_code == 401
    assert anon.post(
        '/api/automation/run',
        json={'query': 'intern', 'limit': 1},
        headers={'X-Automation-Secret': 'wrong-secret'},
    ).status_code == 401
    assert anon.put('/api/automation/settings', json=payload, headers=scheduler_headers).status_code == 401
    assert anon.put('/api/automation/settings', json=payload, headers=dashboard_headers).status_code == 200

    searches = []

    async def fake_search(query: str, limit: int):
        searches.append((query, limit))
        if query == 'manual backend':
            return ([], [])
        return ([
            SimpleNamespace(
                id='scheduled-job',
                source='remotive',
                title='Scheduled Backend Intern',
                company='Safe Test Org',
                location='Remote',
                url='https://example.com/scheduled-feature5',
                description='A backend internship using Python.',
                tags=['Python'],
                posted_at='',
                job_type='internship',
            )
        ], [])

    async def fake_analyze(**kwargs):
        return SimpleNamespace(
            suitability=SimpleNamespace(score=90, verdict='strong match', gaps=[]),
            model_dump=lambda: {'suitability': {'score': 90}},
        )

    monkeypatch.setattr('app.services.automation_service.search_jobs_detailed', fake_search)
    monkeypatch.setattr('app.services.automation_service.analyze_job', fake_analyze)

    manual = anon.post(
        '/api/automation/run',
        json={'query': 'manual backend', 'limit': 1},
        headers=dashboard_headers,
    )
    assert manual.status_code == 200
    assert manual.json()['run']['kind'] == 'manual'
    assert searches == [('manual backend', 1)]

    scheduled = anon.post(
        '/api/automation/run',
        json={'query': 'backend intern', 'limit': 1},
        headers=scheduler_headers,
    )
    assert scheduled.status_code == 200
    run = scheduled.json()['run']
    assert run['kind'] == 'scheduled'
    assert run['status'] == 'completed'
    assert run['queued'] == 1
    assert run['submitted'] == 0
    assert searches == [('manual backend', 1), ('backend intern', 1)]

    assert anon.put(
        '/api/automation/settings',
        json={**payload, 'enabled': False},
        headers=dashboard_headers,
    ).status_code == 200
    disabled = anon.post(
        '/api/automation/run',
        json={'query': 'backend intern', 'limit': 1},
        headers=scheduler_headers,
    ).json()['run']
    assert disabled['kind'] == 'scheduled'
    assert disabled['status'] == 'skipped'
    assert searches == [('manual backend', 1), ('backend intern', 1)]

    assert anon.put(
        '/api/automation/settings',
        json={**payload, 'paused': True},
        headers=dashboard_headers,
    ).status_code == 200
    paused = anon.post(
        '/api/automation/run',
        json={'query': 'backend intern', 'limit': 1},
        headers=scheduler_headers,
    ).json()['run']
    assert paused['status'] == 'skipped'
    assert searches == [('manual backend', 1), ('backend intern', 1)]


def test_profile_includes_extra_fields_and_persists():
    payload = {
        "name": "Test User",
        "email": "test@example.com",
        "location": "Mumbai",
        "education": "B.Tech CSE",
        "skills": "Python, React",
        "interests": "Backend",
        "resume_text": "Resume body",
        "phone": "+91-90000-00000",
        "links": "https://github.com/test",
        "projects": "Internship Hunter - built job tracker",
        "experience": "Intern at Example Co",
        "certifications": "AWS CCP",
    }
    r = client.put("/api/profile", json=payload)
    assert r.status_code == 200
    data = r.json()
    for k in ["phone", "links", "projects", "experience", "certifications"]:
        assert data[k] == payload[k]
    g = client.get("/api/profile")
    assert g.status_code == 200
    gd = g.json()
    assert gd["projects"] == payload["projects"]
    assert gd["experience"] == payload["experience"]


def test_resume_extract_txt_returns_structured_fields():
    files = {"file": ("resume.txt", b"Jane Doe\njane@example.com\n+1 555 111 2222\n\nSkills\nPython, SQL\n\nEducation\nBSc Computer Science\n\nProjects\nBuilt API service\n", "text/plain")}
    r = client.post("/api/resume/extract", files=files)
    assert r.status_code == 200
    data = r.json()
    assert data["filename"] == "resume.txt"
    assert data["characters"] > 10
    assert "structured" in data
    s = data["structured"]
    assert s["email"] == "jane@example.com"
    assert any("Python" in x for x in s["skills"])
    assert any("BSc" in x or "Computer" in x for x in s["education"])
    assert any("API" in x for x in s["projects"])


def test_resume_extract_rejects_unsupported_type():
    files = {"file": ("resume.exe", b"MZ-binary", "application/octet-stream")}
    r = client.post("/api/resume/extract", files=files)
    assert r.status_code == 400
    assert "Unsupported" in r.json()["detail"]


def test_resume_extract_docx_minimal():
    import io, zipfile
    doc = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' \
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' \
        '<w:body>' \
        '<w:p><w:r><w:t>John Smith</w:t></w:r></w:p>' \
        '<w:p><w:r><w:t>john.smith@example.com</w:t></w:r></w:p>' \
        '<w:p><w:r><w:t>Skills</w:t></w:r></w:p>' \
        '<w:p><w:r><w:t>Python, FastAPI</w:t></w:r></w:p>' \
        '<w:p><w:r><w:t>Education</w:t></w:r></w:p>' \
        '<w:p><w:r><w:t>BEng Software Engineering</w:t></w:r></w:p>' \
        '</w:body></w:document>'
    content_types = '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    rels = '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("[Content_Types].xml", content_types)
        z.writestr("_rels/.rels", rels)
        z.writestr("word/document.xml", doc)
    files = {"file": ("resume.docx", buf.getvalue(), "application/vnd.openxmlformats-officedocument.wordprocessingml.document")}
    r = client.post("/api/resume/extract", files=files)
    assert r.status_code == 200
    data = r.json()
    assert "John Smith" in data["text"]
    assert data["structured"]["email"] == "john.smith@example.com"
    assert any("Python" in s for s in data["structured"]["skills"])


def test_resume_extract_pdf_from_generated_candidate_file():
    from app.services.pdf_service import build_resume_pdf

    pdf = build_resume_pdf(
        name="Jamie Example",
        email="jamie@example.test",
        phone="",
        location="Remote",
        sections=[("Skills", "Python, SQL"), ("Projects", "Built a Python API")],
    )
    response = client.post(
        "/api/resume/extract",
        files={"file": ("resume.pdf", pdf, "application/pdf")},
    )

    assert response.status_code == 200
    data = response.json()
    assert data["filename"] == "resume.pdf"
    assert "Jamie Example" in data["text"]
    assert "Python" in data["text"]
    assert data["structured"]["email"] == "jamie@example.test"


def test_resume_extract_rejects_oversized_upload():
    from app.routers.resume import MAX_RESUME_UPLOAD_BYTES

    response = client.post(
        "/api/resume/extract",
        files={"file": ("resume.txt", b"x" * (MAX_RESUME_UPLOAD_BYTES + 1), "text/plain")},
    )
    assert response.status_code == 400
    assert "5MB" in response.json()["detail"]


def test_docx_extraction_rejects_oversized_xml_before_expansion():
    import io
    import zipfile

    from app.services.resume_service import MAX_DOCX_XML_BYTES, extract_text_from_docx

    docx = io.BytesIO()
    with zipfile.ZipFile(docx, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("word/document.xml", b"x" * (MAX_DOCX_XML_BYTES + 1))

    try:
        extract_text_from_docx(docx.getvalue())
    except ValueError as error:
        assert "too large" in str(error)
    else:
        raise AssertionError("Oversized DOCX XML must be rejected.")


def test_resume_section_relevance_only_reorders_saved_content():
    from app.services.resume_service import prioritize_verified_profile_sections

    sections = [
        ("Education", "Computer science degree"),
        ("Skills", "Python and SQL"),
        ("Projects", "Built a FastAPI service"),
    ]
    result = prioritize_verified_profile_sections(sections, "Python FastAPI backend intern")

    assert result == [
        ("Skills", "Python and SQL"),
        ("Projects", "Built a FastAPI service"),
        ("Education", "Computer science degree"),
    ]


def test_profile_resume_downloads_are_provider_independent_and_source_only(monkeypatch):
    profile = {
        "name": "Verified Candidate",
        "email": "verified@example.test",
        "phone": "+1 555 0100",
        "location": "Remote",
        "education": "BSc Computer Science",
        "skills": "Python, SQL",
        "resume_text": "Built an API for a course project using Python.",
        "projects": "FastAPI inventory API built for a class project.",
        "experience": "Software intern supporting documented REST APIs.",
        "certifications": "Python fundamentals certificate.",
        "links": "https://example.test/portfolio",
    }
    saved = client.put("/api/profile", json=profile)
    assert saved.status_code == 200

    async def unexpected_ai_call(*args, **kwargs):
        raise AssertionError("Profile-based document downloads must not call AI.")

    monkeypatch.setattr("app.routers.resume.assist_resume", unexpected_ai_call)
    payload = {
        "target_role": "Backend Intern",
        "job_description": "Python API and SQL experience preferred.",
    }
    pdf_response = client.post("/api/resume/tailored-pdf", json=payload)
    assert pdf_response.status_code == 200
    assert pdf_response.headers["content-type"] == "application/pdf"
    assert pdf_response.content.startswith(b"%PDF-")
    from app.services.resume_service import extract_text_from_pdf
    pdf_text = extract_text_from_pdf(pdf_response.content)
    assert "Verified Candidate" in pdf_text
    assert "FastAPI inventory API built for a class project." in pdf_text
    assert "Fabricated" not in pdf_text

    docx_response = client.post("/api/resume/tailored-docx", json=payload)
    assert docx_response.status_code == 200
    assert docx_response.headers["content-type"].startswith(
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    )
    import io
    import zipfile
    from xml.etree import ElementTree

    with zipfile.ZipFile(io.BytesIO(docx_response.content)) as archive:
        document = ElementTree.fromstring(archive.read("word/document.xml"))
    docx_text = " ".join(node.text or "" for node in document.iter() if node.tag.endswith("}t"))
    assert "Verified Candidate" in docx_text
    assert "Python fundamentals certificate." in docx_text
    assert "Fabricated" not in docx_text


def test_profile_resume_downloads_require_saved_candidate_data():
    response = client.put("/api/profile", json={})
    assert response.status_code == 200

    for path in ("/api/resume/tailored-pdf", "/api/resume/tailored-docx"):
        response = client.post(path, json={})
        assert response.status_code == 400
        assert "Save candidate details" in response.json()["detail"]

    response = client.put("/api/profile", json={"name": "Name Only Candidate"})
    assert response.status_code == 200
    pdf_response = client.post("/api/resume/tailored-pdf", json={})
    assert pdf_response.status_code == 200
    from app.services.resume_service import extract_text_from_pdf
    assert "Name Only Candidate" in extract_text_from_pdf(pdf_response.content)
    assert "No saved profile details were available" not in extract_text_from_pdf(pdf_response.content)

    docx_response = client.post("/api/resume/tailored-docx", json={})
    assert docx_response.status_code == 200
    import io
    import zipfile
    from xml.etree import ElementTree

    with zipfile.ZipFile(io.BytesIO(docx_response.content)) as archive:
        document = ElementTree.fromstring(archive.read("word/document.xml"))
    assert "Name Only Candidate" in " ".join(
        node.text or "" for node in document.iter() if node.tag.endswith("}t")
    )


def test_resume_version_create_list_compare():
    v1 = {
        "kind": "uploaded",
        "label": "Original upload",
        "source_filename": "resume.txt",
        "resume_text": "Name\nSkills\nPython\nProjects\nBuilt app",
        "structured": {"skills": ["Python"]},
    }
    r1 = client.post("/api/resume/versions", json=v1)
    assert r1.status_code == 200
    d1 = r1.json()
    assert d1["id"] > 0
    assert d1["kind"] == "uploaded"
    assert d1["source_filename"] == "resume.txt"

    v2 = {
        "kind": "tailored",
        "label": "Tailored for Backend Intern",
        "resume_text": "Name\nSkills\nPython, SQL\nProjects\nBuilt app\nExperience\nInterned",
        "structured": {"skills": ["Python", "SQL"]},
        "tailored_summary": "Tailored summary",
        "suggested_bullets": ["Built API"],
        "target_role": "Backend Intern",
    }
    r2 = client.post("/api/resume/versions", json=v2)
    assert r2.status_code == 200
    d2 = r2.json()

    ls = client.get("/api/resume/versions")
    assert ls.status_code == 200
    ids = [x["id"] for x in ls.json()]
    assert d1["id"] in ids and d2["id"] in ids
    assert next(item for item in ls.json() if item["id"] == d1["id"])["source_filename"] == "resume.txt"

    cmp = client.get(f"/api/resume/versions/compare?left_id={d1['id']}&right_id={d2['id']}")
    assert cmp.status_code == 200
    cd = cmp.json()
    assert cd["left_id"] == d1["id"]
    assert cd["right_id"] == d2["id"]
    assert isinstance(cd["added_lines"], list)
    assert isinstance(cd["removed_lines"], list)
    assert cd["summary_changed"] is True


def test_unauthenticated_access_blocked_and_discovery_public():
    anon = CSRFTestClient(app)

    assert anon.get("/api/health").status_code == 200
    status_res = anon.get("/api/auth/status")
    assert status_res.status_code == 200
    assert status_res.json()["authenticated"] is False
    assert status_res.json()["user"] is None

    search_res = anon.get("/api/jobs/search", params={"q": "", "discover": "false", "limit": 5})
    assert search_res.status_code == 200
    assert anon.get("/api/jobs/suggestions", params={"q": "py"}).status_code == 200

    protected_requests = [
        ("GET", "/api/auth/me", {}),
        ("GET", "/api/profile", {}),
        ("PUT", "/api/profile", {"json": {"name": "Blocked"}}),
        ("GET", "/api/applications", {}),
        ("POST", "/api/applications", {"json": {"title": "Blocked"}}),
        ("POST", "/api/analyze", {"json": {"job_description": "A sufficiently long Python internship job description."}}),
        ("POST", "/api/resume/assist", {"json": {"job_description": "A sufficiently long Python internship job description.", "resume_text": "A sufficiently long resume text with Python."}}),
        ("POST", "/api/resume/extract", {"files": {"file": ("r.txt", b"Test resume content", "text/plain")}}),
        ("GET", "/api/resume/versions", {}),
        ("POST", "/api/resume/tailored-pdf", {"json": {}}),
        ("GET", "/api/automation/status", {}),
        ("POST", "/api/automation/run", {"json": {"query": "intern", "limit": 1}}),
        ("GET", "/api/ai/status", {}),
        ("GET", "/api/saved-searches", {}),
        ("POST", "/api/jobs/1/match", {"json": {"use_ai": False}}),
        ("POST", "/api/jobs/match/batch", {"json": {"job_ids": [1], "use_ai": False}}),
    ]
    for method, path, kwargs in protected_requests:
        resp = anon.request(method, path, **kwargs)
        assert resp.status_code == 401, f"{method} {path} expected 401, got {resp.status_code}"


def test_session_register_login_persistence_and_logout():
    anon = CSRFTestClient(app)
    email = "session-student@example.test"
    password = "student-password-123"

    reg = anon.post("/api/auth/register", json={"email": email, "password": password})
    assert reg.status_code == 200
    assert reg.json()["user"]["email"] == email
    assert "password" not in reg.text
    cookie_val = anon.cookies.get("ih_session")
    assert cookie_val

    # Session persists across requests (simulated refresh with cookie)
    refreshed = CSRFTestClient(app)
    refreshed.cookies.set("ih_session", cookie_val)
    me_res = refreshed.get("/api/auth/me")
    assert me_res.status_code == 200
    assert me_res.json()["user"]["email"] == email
    status_res = refreshed.get("/api/auth/status")
    assert status_res.status_code == 200
    assert status_res.json()["authenticated"] is True
    assert refreshed.get("/api/profile").status_code == 200

    # Get CSRF token for logout (cookie-authenticated state-changing request)
    csrf_res = refreshed.get("/api/csrf-token")
    csrf_token = csrf_res.json().get("csrf_token", "") if csrf_res.status_code == 200 else ""

    # Logout revokes session token in DB and invalidates subsequent requests
    # Must include CSRF token since logout is a cookie-authenticated state-changing operation
    out = refreshed.post("/api/auth/logout", headers={"X-CSRF-Token": csrf_token})
    assert out.status_code == 200
    assert refreshed.get("/api/auth/me").status_code == 401
    assert refreshed.get("/api/profile").status_code == 401

    # Replaying old cookie must fail with 401
    replay = CSRFTestClient(app)
    replay.cookies.set("ih_session", cookie_val)
    # Replay without CSRF token → 401
    assert replay.get("/api/auth/me").status_code == 401
    assert replay.get("/api/profile").status_code == 401

    # Wrong password rejected; valid login restores session
    assert anon.post("/api/auth/login", json={"email": email, "password": "wrong"}).status_code == 401
    relogin = anon.post("/api/auth/login", json={"email": email, "password": password})
    assert relogin.status_code == 200
    assert anon.get("/api/auth/me").status_code == 200


def test_session_cookie_is_secure_in_production_even_without_env_flag():
    from types import SimpleNamespace
    from fastapi import Response
    from app.services.auth_service import clear_session_cookie, set_session_cookie

    prod = SimpleNamespace(
        session_cookie_name="ih_session", session_ttl_days=14,
        session_cookie_secure=False, session_cookie_samesite="lax", app_env="production",
    )
    response = Response()
    set_session_cookie(response, "token-value", prod)
    cookie_header = response.headers.get("set-cookie", "")
    assert "httponly" in cookie_header.lower()
    assert "secure" in cookie_header.lower()
    cleared = Response()
    clear_session_cookie(cleared, prod)
    assert "secure" in cleared.headers.get("set-cookie", "").lower()

    dev = SimpleNamespace(
        session_cookie_name="ih_session", session_ttl_days=14,
        session_cookie_secure=False, session_cookie_samesite="lax", app_env="development",
    )
    local = Response()
    set_session_cookie(local, "token-value", dev)
    assert "secure" not in local.headers.get("set-cookie", "").lower()


def test_demo_account_development_only_and_preserves_data(monkeypatch, tmp_path):
    from app.config import Settings

    seed_file = tmp_path / "dev_seed_credentials.txt"
    disabled_settings = Settings(
        database_url=os.environ["DATABASE_URL"],
        app_env="development",
        auth_demo_enabled=False,
        auth_dev_seed_file=str(seed_file),
    )
    monkeypatch.setattr("app.routers.auth.get_settings", lambda: disabled_settings)
    monkeypatch.setattr("app.auth.get_settings", lambda: disabled_settings)

    anon = CSRFTestClient(app)
    assert anon.get("/api/auth/status").json()["demo_available"] is False
    assert anon.post("/api/auth/demo").status_code == 403

    prod_settings = Settings(
        database_url=os.environ["DATABASE_URL"],
        app_env="production",
        auth_demo_enabled=True,
        auth_dev_seed_file=str(seed_file),
    )
    monkeypatch.setattr("app.routers.auth.get_settings", lambda: prod_settings)
    assert anon.get("/api/auth/status").json()["demo_available"] is False
    assert anon.post("/api/auth/demo").status_code == 403

    dev_settings = Settings(
        database_url=os.environ["DATABASE_URL"],
        app_env="development",
        auth_demo_enabled=True,
        auth_demo_email="demo-dev@example.test",
        auth_dev_seed_file=str(seed_file),
    )
    monkeypatch.setattr("app.routers.auth.get_settings", lambda: dev_settings)
    monkeypatch.setattr("app.auth.get_settings", lambda: dev_settings)

    status_data = anon.get("/api/auth/status").json()
    assert status_data["demo_available"] is True
    assert "password" not in str(status_data).lower()

    demo_res = anon.post("/api/auth/demo")
    assert demo_res.status_code == 200
    assert demo_res.json()["user"]["email"] == "demo-dev@example.test"
    assert anon.get("/api/auth/me").status_code == 200

    # Existing demo user data must be preserved across repeated demo logins
    assert anon.put("/api/profile", json={"name": "Preserved Demo Student", "skills": "Python"}).status_code == 200
    anon2 = CSRFTestClient(app)
    assert anon2.post("/api/auth/demo").status_code == 200
    assert anon2.get("/api/profile").json()["name"] == "Preserved Demo Student"


def test_cross_user_data_isolation():
    alice = CSRFTestClient(app)
    bob = CSRFTestClient(app)

    _register_or_login(alice, "alice-iso@example.test", "alice-pass-123")
    _register_or_login(bob, "bob-iso@example.test", "bob-pass-123")

    # Profile isolation
    assert alice.put("/api/profile", json={"name": "Alice", "skills": "Python, FastAPI"}).status_code == 200
    assert bob.get("/api/profile").json()["name"] == ""
    assert bob.put("/api/profile", json={"name": "Bob", "skills": "Java"}).status_code == 200
    assert alice.get("/api/profile").json()["name"] == "Alice"

    # Application tracker isolation
    app_res = alice.post("/api/applications", json={"title": "Alice Role", "company": "Acme", "url": "https://example.test/alice-only"})
    assert app_res.status_code == 200
    alice_app_id = app_res.json()["id"]
    assert all(item["id"] != alice_app_id for item in bob.get("/api/applications").json())
    assert bob.get(f"/api/applications/{alice_app_id}").status_code == 404
    assert bob.patch(f"/api/applications/{alice_app_id}", json={"status": "applied"}).status_code == 404
    assert bob.delete(f"/api/applications/{alice_app_id}").status_code == 404

    # Saved search isolation
    ss_res = alice.post("/api/saved-searches", json={"name": "Alice Search", "query": "python", "filters": {}})
    assert ss_res.status_code == 200
    ss_id = ss_res.json()["id"]
    assert all(item["id"] != ss_id for item in bob.get("/api/saved-searches").json())
    assert bob.put(f"/api/saved-searches/{ss_id}", json={"name": "Hijack", "query": "java", "filters": {}}).status_code == 404
    assert bob.delete(f"/api/saved-searches/{ss_id}").status_code == 404

    # Resume version isolation
    rv_res = alice.post("/api/resume/versions", json={"kind": "uploaded", "label": "Alice CV", "resume_text": "Alice Python resume"})
    assert rv_res.status_code == 200
    rv_id = rv_res.json()["id"]
    assert all(item["id"] != rv_id for item in bob.get("/api/resume/versions").json())
    assert bob.get(f"/api/resume/versions/{rv_id}").status_code == 404

    # Automation isolation
    assert alice.put("/api/automation/settings", json={
        "enabled": True, "paused": False, "emergency_stop": False,
        "daily_limit": 9, "min_match_score": 80, "allowed_locations": "Remote",
        "allowed_roles": "Backend", "excluded_companies": "", "mode": "manual_review_only",
    }).status_code == 200
    bob_auto = bob.get("/api/automation/status").json()
    assert bob_auto["settings"]["daily_limit"] != 9
    assert bob_auto["settings"]["enabled"] is False

    # Match score isolation on same job
    with db_module.SessionLocal() as db:
        from app.models.db_models import JobListing
        job = db.query(JobListing).filter(JobListing.dedupe_key == "iso-job-1").first()
        if not job:
            job = JobListing(
                dedupe_key="iso-job-1", external_id="iso-1", source="remotive",
                title="Python FastAPI Intern", company="IsoCo", location="Remote",
                url="https://example.test/iso-1", description="Required: Python and FastAPI.",
                tags="python,fastapi", required_skills="Python,FastAPI",
            )
            db.add(job)
            db.commit()
            db.refresh(job)
        job_id = job.id

    alice_match = alice.post(f"/api/jobs/{job_id}/match", json={"use_ai": False, "force_refresh": True}).json()
    bob_match = bob.post(f"/api/jobs/{job_id}/match", json={"use_ai": False, "force_refresh": True}).json()
    assert alice_match["overall_score"] != bob_match["overall_score"]
    assert "python" in [s.lower() for s in alice_match["matching_skills"]]
    assert "python" not in [s.lower() for s in bob_match["matching_skills"]]


def test_phase3_normalization_edge_cases():
    rem = normalize_remotive({
        "id": 201,
        "title": "Cloud &amp; Backend Intern",
        "company_name": "CloudNine &amp; Co",
        "url": "https://remotive.com/remote-jobs/dev/cloud-intern-201?utm_source=feed",
        "candidate_required_location": "Anywhere",
        "description": "<p>Build hybrid cloud tooling with FastAPI and Docker.</p>",
        "tags": ["Python"],
        "job_type": "internship",
        "publication_date": "2026-12-01",
    })
    assert rem is not None
    assert rem["title"] == "Cloud & Backend Intern"
    assert rem["company"] == "CloudNine & Co"
    assert rem["work_mode"] == "remote"
    assert rem["category"] == "internship"
    assert "fastapi" in rem["required_skills"]

    jbc_no_sal = normalize_jobicy({
        "id": 301,
        "jobTitle": "Graduate Backend Engineer",
        "companyName": "ScaleUp",
        "url": "https://jobicy.com/jobs/301",
        "jobGeo": "USA",
        "jobLevel": "Entry Level",
        "jobExcerpt": "Work with PostgreSQL and Go.",
        "annualSalaryMin": None,
        "annualSalaryMax": None,
        "salaryCurrency": "USD",
    })
    assert jbc_no_sal is not None
    assert jbc_no_sal["salary_text"] == ""
    assert jbc_no_sal["category"] == "entry_level"
    assert jbc_no_sal["work_mode"] == "remote"

    jbc_sal = normalize_jobicy({
        "id": 302,
        "jobTitle": "Data Intern",
        "companyName": "Metrics",
        "url": "https://jobicy.com/jobs/302",
        "jobGeo": "Remote",
        "jobDescription": "SQL and Python",
        "annualSalaryMin": 50000,
        "annualSalaryMax": 70000,
        "salaryCurrency": "USD",
    })
    assert jbc_sal is not None
    assert jbc_sal["salary_text"] == "50,000 - 70,000 USD"


def test_phase3_public_discovery_pagination_dedupe_and_unavailable_sources(monkeypatch):
    anon = CSRFTestClient(app)

    async def fake_discover(db, *, query, limit, location="", country="", source=""):
        jobs = [
            {
                "external_id": "p3-r1", "source": "remotive", "title": "Platform Intern p3", "company": "DupCorp",
                "location": "Berlin", "country": "Germany", "work_mode": "remote",
                "url": "https://remotive.com/jobs/p3-r1", "application_url": "https://remotive.com/jobs/p3-r1",
                "description": "Use FastAPI and Kubernetes.", "tags": ["python"], "required_skills": ["python", "fastapi"],
                "salary_text": "", "posted_at": "2026-12-10", "job_type": "internship", "category": "internship",
                "dedupe_key": "url::https://remotive.com/jobs/p3-r1",
            },
            {
                "external_id": "p3-j1", "source": "jobicy", "title": "Platform Intern p3", "company": "DupCorp",
                "location": "Remote", "country": "", "work_mode": "remote",
                "url": "https://jobicy.com/jobs/p3-j1", "application_url": "https://jobicy.com/jobs/p3-j1",
                "description": "Use FastAPI and Kubernetes.", "tags": ["python"], "required_skills": ["python"],
                "salary_text": "", "posted_at": "2026-12-09", "job_type": "internship", "category": "internship",
                "dedupe_key": "url::https://jobicy.com/jobs/p3-j1",
            },
            {
                "external_id": "p3-a1", "source": "arbeitnow", "title": "Frontend Intern p3", "company": "SoloCo",
                "location": "Munich", "country": "Germany", "work_mode": "onsite",
                "url": "https://arbeitnow.com/jobs/p3-a1", "application_url": "https://arbeitnow.com/jobs/p3-a1",
                "description": "React and TypeScript.", "tags": ["react"], "required_skills": ["react"],
                "salary_text": "", "posted_at": "2026-12-11", "job_type": "internship", "category": "internship",
                "dedupe_key": "url::https://arbeitnow.com/jobs/p3-a1",
            },
            {
                "external_id": "p3-a2", "source": "arbeitnow", "title": "Data Analyst p3", "company": "DataCo",
                "location": "Remote", "country": "India", "work_mode": "remote",
                "url": "https://arbeitnow.com/jobs/p3-a2", "application_url": "https://arbeitnow.com/jobs/p3-a2",
                "description": "SQL and Tableau.", "tags": ["sql"], "required_skills": ["sql"],
                "salary_text": "", "posted_at": "2026-12-08", "job_type": "full_time", "category": "entry_level",
                "dedupe_key": "url::https://arbeitnow.com/jobs/p3-a2",
            },
        ]
        created, fresh_keys = job_service._upsert_jobs(db, jobs)
        db.commit()
        return (
            created,
            ["Jobicy timed out; saved listings are still available."],
            [
                JobSourceStatusOut(source="remotive", status="available", result_count=1),
                JobSourceStatusOut(source="arbeitnow", status="available", result_count=2),
                JobSourceStatusOut(source="jobicy", status="unavailable", result_count=0, warning="Jobicy timed out; saved listings are still available."),
            ],
            fresh_keys,
        )

    monkeypatch.setattr(jobs_router, "discover_and_store_jobs_with_status", fake_discover)

    # Public search without auth: deduplicates DupCorp cross-source entry -> total=3
    p1 = anon.get("/api/jobs/search", params={"q": "p3", "limit": 2, "page": 1})
    assert p1.status_code == 200
    d1 = p1.json()
    assert d1["total"] == 3
    assert d1["count"] == 2
    assert len(d1["warnings"]) == 1
    assert any(s["status"] == "unavailable" for s in d1["source_statuses"])

    p2 = anon.get("/api/jobs/search", params={"q": "p3", "limit": 2, "page": 2, "discover": "false"})
    assert p2.status_code == 200
    d2 = p2.json()
    assert d2["total"] == 3
    assert d2["count"] == 1

    # Location filter matches country="Germany" even when location="Berlin" / "Munich"
    loc_res = anon.get("/api/jobs/search", params={"q": "p3", "location": "Germany", "discover": "false"})
    assert loc_res.status_code == 200
    assert loc_res.json()["total"] == 2

    # Skills filter matches description keyword "Kubernetes"
    skill_res = anon.get("/api/jobs/search", params={"q": "p3", "skills": "Kubernetes", "discover": "false"})
    assert skill_res.status_code == 200
    assert skill_res.json()["total"] == 1
    assert skill_res.json()["results"][0]["company"] == "DupCorp"

    # Source-specific filter still finds Jobicy's listing
    src_res = anon.get("/api/jobs/search", params={"q": "p3", "source": "jobicy", "discover": "false"})
    assert src_res.status_code == 200
    assert src_res.json()["total"] == 1
    assert src_res.json()["results"][0]["url"] == "https://jobicy.com/jobs/p3-j1"

    # Public suggestions and individual job details + original URL preserved
    sug = anon.get("/api/jobs/suggestions", params={"q": "Platform p3"})
    assert sug.status_code == 200
    assert any("Platform Intern p3" in item for item in sug.json())

    job_db_id = src_res.json()["results"][0]["db_id"]
    detail = anon.get(f"/api/jobs/{job_db_id}")
    assert detail.status_code == 200
    assert detail.json()["application_url"] == "https://jobicy.com/jobs/p3-j1"

    # Saved searches remain protected for anon, accessible for authenticated client
    assert anon.get("/api/saved-searches").status_code == 401
    assert anon.post("/api/saved-searches", json={"name": "Anon", "query": "p3", "filters": {}}).status_code == 401
    authed_ss = client.post("/api/saved-searches", json={"name": "Authed p3", "query": "p3", "filters": {"work_mode": "remote"}})
    assert authed_ss.status_code == 200
    client.delete(f"/api/saved-searches/{authed_ss.json()['id']}")


def test_phase4_analyze_deterministic_fallback_when_unconfigured_or_failing(monkeypatch):
    from app.services import analysis_service

    # 1. Unconfigured AI provider -> grounded deterministic fallback (never claims AI)
    monkeypatch.setattr(analysis_service, "_has_any_configured_provider", lambda: False)
    r = client.post(
        "/api/analyze",
        json={
            "job_description": (
                "Title: Backend Software Engineering Intern\n"
                "Responsibilities:\n"
                "- Build FastAPI endpoints and SQL queries\n"
                "Requirements:\n"
                "- Python and FastAPI\n"
                "- SQL\n"
                "Preferred:\n"
                "- Docker\n"
            ),
            "resume_text": "Built a FastAPI service using Python and SQL.",
            "skills": "Python, FastAPI, SQL",
            "interests": "remote backend",
        },
    )
    assert r.status_code == 200
    data = r.json()
    assert data["analysis_mode"] == "deterministic"
    assert data["ai_used"] is False
    assert data["provider_used"] == "rule_based"
    assert "No free AI provider" in data["warning"]
    assert data["analysis"]["role_title"] == "Backend Software Engineering Intern"
    assert data["analysis"]["seniority"] == "intern"
    assert "python" in [s.lower() for s in data["analysis"]["required_skills"]]
    assert "docker" in [s.lower() for s in data["analysis"]["preferred_skills"]]
    assert data["analysis"]["responsibilities"] == ["Build FastAPI endpoints and SQL queries"]
    assert 55 <= data["suitability"]["score"] < 85
    assert data["suitability"]["verdict"] in {"good match", "strong match"}
    assert "Docker" not in " ".join(data["suitability"]["strengths"])
    assert any(item["skill"].lower() == "docker" and item["status"] == "missing" for item in data["suitability"]["skill_gap_analysis"])

    # 2. Provider configured, but fails/quota exhausted -> still falls back safely and redacts secrets
    monkeypatch.setattr(analysis_service, "_has_any_configured_provider", lambda: True)

    async def fail_chat(*args, **kwargs):
        raise ai_service.AIServiceError("OpenRouter rate limited")

    monkeypatch.setattr(analysis_service, "chat_json_with_meta", fail_chat)
    r2 = client.post(
        "/api/analyze",
        json={
            "job_description": "Requirements:\n- Java and Kubernetes\nPreferred:\n- Terraform\n",
            "resume_text": "I know Python.",
            "skills": "Python",
            "interests": "",
        },
    )
    assert r2.status_code == 200
    d2 = r2.json()
    assert d2["analysis_mode"] == "deterministic"
    assert d2["ai_used"] is False
    assert d2["suitability"]["score"] < 40
    assert "rule-based" in d2["warning"].lower()
    assert any(item["skill"].lower() == "java" and item["status"] == "missing" for item in d2["suitability"]["skill_gap_analysis"])


def test_phase4_analyze_profile_enrichment_and_cross_user_isolation(monkeypatch):
    from app.services import analysis_service

    monkeypatch.setattr(analysis_service, "_has_any_configured_provider", lambda: False)
    alice = CSRFTestClient(app)
    bob = CSRFTestClient(app)
    _register_or_login(alice, "alice-p4@example.test", "alice-pass-123")
    _register_or_login(bob, "bob-p4@example.test", "bob-pass-123")

    assert alice.put(
        "/api/profile",
        json={
            "name": "Alice P4",
            "skills": "Python, FastAPI, SQL",
            "education": "B.Tech Computer Science",
            "projects": "FastAPI job tracker with SQL",
            "experience": "Python backend intern",
            "location": "Remote",
            "resume_text": "Built Python and FastAPI APIs.",
        },
    ).status_code == 200

    jd = "Requirements:\n- Python\n- FastAPI\n- SQL\n- Pursuing Bachelor's in Computer Science\n"
    alice_res = alice.post("/api/analyze", json={"job_description": jd})
    bob_res = bob.post("/api/analyze", json={"job_description": jd})
    assert alice_res.status_code == 200
    assert bob_res.status_code == 200
    assert alice_res.json()["suitability"]["score"] > bob_res.json()["suitability"]["score"]
    assert bob_res.json()["suitability"]["verdict"] == "insufficient data"
    assert bob_res.json()["suitability"]["score"] == 0


def test_phase4_circuit_breaker_skips_blocked_provider_without_reserving_quota(monkeypatch):
    settings = SimpleNamespace(
        ai_provider_mode="auto",
        ai_paid_usage_ceiling_inr=0.0,
        ai_daily_request_limit=200,
        ai_provider_daily_request_limit=100,
        ai_openrouter_daily_request_limit=50,
        ai_cache_enabled=False,
        ai_cache_ttl_seconds=0,
        ai_circuit_failure_threshold=3,
        ai_circuit_cooldown_seconds=300,
        ai_prompt_version="test-v1",
        ai_task_routes_json='{"job_description_analysis":["gemini/gemini-3.5-flash-lite","openrouter/meta/muse-ember-1.1:free"]}',
        ai_total_budget_seconds=5,
        ai_max_retries=1,
        ai_retry_delay_seconds=0,
        gemini_api_key="g",
        gemini_model="gemini-3.5-flash-lite",
        gemini_fallback_models="",
        gemini_free_models="gemini-3.5-flash-lite",
        gemini_timeout_seconds=1,
        openrouter_api_key="o",
        openrouter_enabled=True,
        openrouter_model="meta/muse-ember-1.1:free",
        openrouter_free_models="meta/muse-ember-1.1:free",
        openrouter_base_url="https://openrouter.ai/api/v1",
        openrouter_timeout_seconds=1,
        nvidia_api_key="",
        nvidia_enabled=False,
        nvidia_free_tier_confirmed=False,
        nvidia_model="",
        nvidia_fallback_models="",
        nvidia_free_models="",
        ollama_enabled=False,
        ollama_base_url="http://127.0.0.1:11434",
        ollama_model="",
        ollama_free_models="",
        litellm_enabled=False,
        litellm_base_url="http://127.0.0.1:4000",
        litellm_model="",
        litellm_master_key="",
        litellm_free_models="",
    )
    monkeypatch.setattr(ai_service, "get_settings", lambda: settings)

    reserved_providers = []

    def fake_blocked(provider: str):
        return "circuit breaker open" if provider == "gemini" else None

    def fake_reserve(provider: str, model: str, task: str, s):
        reserved_providers.append(provider)
        return ai_usage.UsageReservation(True)

    async def should_not_call_gemini(*args, **kwargs):
        raise AssertionError("Blocked gemini provider must not be called")

    async def ok_openrouter(*args, **kwargs):
        return ai_service.ai_providers.ProviderResponse(
            text='{"ok": true}',
            model_used="meta/muse-ember-1.1:free",
            tokens={"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
        )

    async def verify_or(model, s):
        return True, ""

    monkeypatch.setattr(ai_service.usage_manager, "provider_unavailable_reason", fake_blocked)
    monkeypatch.setattr(ai_service.usage_manager, "reserve", fake_reserve)
    monkeypatch.setattr(ai_service.usage_manager, "record_success", lambda *a, **k: None)
    monkeypatch.setattr(ai_service.usage_manager, "record_failure", lambda *a, **k: None)
    monkeypatch.setattr(ai_service.ai_providers, "call_gemini", should_not_call_gemini)
    monkeypatch.setattr(ai_service.ai_providers, "call_openrouter", ok_openrouter)
    monkeypatch.setattr(ai_service.ai_policy, "verify_openrouter_model", verify_or)

    data, model = asyncio.run(ai_service.chat_json("sys", "usr", task="job_description_analysis"))
    assert data["ok"] is True
    assert "muse-ember" in model
    assert reserved_providers == ["openrouter"]


def test_phase5_scanned_pdf_corrupt_files_and_binary_txt_rejected():
    from fpdf import FPDF

    # Valid 1-page PDF with zero text (simulates scanned image-only PDF)
    pdf = FPDF()
    pdf.add_page()
    scanned_bytes = bytes(pdf.output())

    r_scan = client.post(
        "/api/resume/extract",
        files={"file": ("scanned.pdf", scanned_bytes, "application/pdf")},
    )
    assert r_scan.status_code == 400
    assert "scanned" in r_scan.json()["detail"].lower()
    assert "ocr" in r_scan.json()["detail"].lower()

    # Corrupt PDF & corrupt DOCX
    r_bad_pdf = client.post(
        "/api/resume/extract",
        files={"file": ("broken.pdf", b"%PDF-1.4 broken-content", "application/pdf")},
    )
    assert r_bad_pdf.status_code == 400

    r_bad_docx = client.post(
        "/api/resume/extract",
        files={"file": ("broken.docx", b"not-a-zip", "application/vnd.openxmlformats-officedocument.wordprocessingml.document")},
    )
    assert r_bad_docx.status_code == 400

    # Binary bytes disguised as .txt
    r_bin_txt = client.post(
        "/api/resume/extract",
        files={"file": ("fake.txt", b"hello\x00world\x00binary", "text/plain")},
    )
    assert r_bin_txt.status_code == 400
    assert "binary" in r_bin_txt.json()["detail"].lower()


def test_phase5_resume_assist_deterministic_fallback_and_structured_skills(monkeypatch):
    from app.services import resume_service

    # Multi-item skill extraction inside Skills section
    structured = resume_service.extract_structured_profile(
        "Alex Student\nalex@example.edu\n\nTechnical Skills\nLanguages: Python, SQL\nFrameworks: FastAPI, React\n\nProjects\nBuilt REST API\n"
    )
    assert "Python" in structured.skills
    assert "FastAPI" in structured.skills
    assert "React" in structured.skills

    # Unconfigured AI -> deterministic resume tailoring fallback
    monkeypatch.setattr(resume_service, "provider_configured", lambda provider, settings: False)
    r = client.post(
        "/api/resume/assist",
        json={
            "target_role": "Backend Intern",
            "job_description": "Requirements:\n- Python\n- FastAPI\n- Docker\nPreferred:\n- Redis\n",
            "resume_text": "Alex Student\nSkills: Python, FastAPI\nProjects: Built a FastAPI service in Python.",
        },
    )
    assert r.status_code == 200
    data = r.json()
    assert data["analysis_mode"] == "deterministic"
    assert data["ai_used"] is False
    assert data["provider_used"] == "rule_based"
    assert "No free AI provider" in data["warning"]
    assert "docker" in [k.lower() for k in data["keywords_to_add"]]
    assert "python" not in [k.lower() for k in data["keywords_to_add"]]


def test_phase5_resume_preview_version_restore_and_skill_diff_isolation():
    alice = CSRFTestClient(app)
    bob = CSRFTestClient(app)
    _register_or_login(alice, "alice-p5@example.test", "alice-pass-123")
    _register_or_login(bob, "bob-p5@example.test", "bob-pass-123")

    assert alice.put(
        "/api/profile",
        json={
            "name": "Alice Resume",
            "email": "alice@example.test",
            "skills": "Python, FastAPI, SQL",
            "projects": "FastAPI Inventory Tracker",
            "education": "B.Tech CS",
        },
    ).status_code == 200

    # Preview works only for Alice's saved profile; Bob sees only his own email/empty sections (never Alice's)
    prev_a = alice.post("/api/resume/preview", json={"target_role": "Backend Intern", "job_description": "Python FastAPI"})
    assert prev_a.status_code == 200
    pa_data = prev_a.json()
    assert pa_data["name"] == "Alice Resume"
    assert any(sec["title"] == "Projects" for sec in pa_data["sections"])

    prev_b = bob.post("/api/resume/preview", json={})
    assert prev_b.status_code == 200
    assert prev_b.json()["name"] != "Alice Resume"
    assert prev_b.json()["email"] == "bob-p5@example.test"
    assert prev_b.json()["sections"] == []
    assert bob.put("/api/profile", json={}).status_code == 200
    assert bob.post("/api/resume/preview", json={}).status_code == 400

    # Create v1 (original upload) and v2 (edited) -> compare includes skills_added/removed & v1 remains intact
    v1 = alice.post(
        "/api/resume/versions",
        json={
            "kind": "uploaded",
            "label": "Original upload: cv.txt",
            "source_filename": "cv.txt",
            "resume_text": "Alice\nSkills\nPython",
            "structured": {"skills": ["Python"]},
        },
    ).json()
    v2 = alice.post(
        "/api/resume/versions",
        json={
            "kind": "tailored",
            "label": "Tailored Backend",
            "target_role": "Backend Intern",
            "resume_text": "Alice\nSkills\nPython, FastAPI, Docker",
            "structured": {"skills": ["Python", "FastAPI", "Docker"]},
            "tailored_summary": "Backend intern",
        },
    ).json()

    cmp = alice.get(f"/api/resume/versions/compare?left_id={v1['id']}&right_id={v2['id']}")
    assert cmp.status_code == 200
    cd = cmp.json()
    assert "FastAPI" in cd["skills_added"]
    assert "Docker" in cd["skills_added"]

    # Restoration endpoint returns preserved original upload and rejects cross-user access
    restored = alice.get(f"/api/resume/versions/{v1['id']}")
    assert restored.status_code == 200
    assert restored.json()["resume_text"] == "Alice\nSkills\nPython"
    assert bob.get(f"/api/resume/versions/{v1['id']}").status_code == 404
    assert bob.get(f"/api/resume/versions/compare?left_id={v1['id']}&right_id={v2['id']}").status_code == 404


def test_phase6_application_workflow_dates_duplicates_stats_and_migration():
    from sqlalchemy import create_engine, inspect

    # 1. Additive migration on legacy applications table without date columns
    legacy_engine = create_engine("sqlite:///:memory:")
    with legacy_engine.begin() as conn:
        conn.exec_driver_sql(
            "CREATE TABLE applications (id INTEGER PRIMARY KEY, user_id INTEGER, title VARCHAR(300), status VARCHAR(50))"
        )
    db_module._ensure_application_columns(legacy_engine)
    cols = {c["name"] for c in inspect(legacy_engine).get_columns("applications")}
    assert {"applied_date", "deadline_date", "follow_up_date"}.issubset(cols)

    # 2. Isolated user tests full workflow
    alice = CSRFTestClient(app)
    bob = CSRFTestClient(app)
    _register_or_login(alice, "alice-p6@example.test", "alice-pass-123")
    _register_or_login(bob, "bob-p6@example.test", "bob-pass-123")

    # Invalid calendar date rejected
    bad_date = alice.post(
        "/api/applications",
        json={"title": "Bad Date Role", "deadline_date": "12-31-2026"},
    )
    assert bad_date.status_code == 422

    # Create manual application in Interested stage
    a1 = alice.post(
        "/api/applications",
        json={
            "title": "Platform Intern",
            "company": "AlphaTech",
            "location": "Remote",
            "url": "https://alphatech.example/jobs/101?utm_source=remotive",
            "status": "interested",
            "deadline_date": "2026-12-30",
            "follow_up_date": "2026-12-22",
            "notes": "Strong match for FastAPI",
            "match_score": 88,
        },
    )
    assert a1.status_code == 200
    d1 = a1.json()
    assert d1["status"] == "interested"
    assert d1["url"] == "https://alphatech.example/jobs/101"
    assert d1["duplicate_existing"] is False

    # Re-saving same URL with tracking query param preserves user's notes and status
    dup = alice.post(
        "/api/applications",
        json={
            "title": "Platform Intern",
            "company": "AlphaTech",
            "url": "https://alphatech.example/jobs/101/?utm_medium=web",
            "status": "saved",
            "notes": "Should NOT overwrite existing notes",
        },
    )
    assert dup.status_code == 200
    dd = dup.json()
    assert dd["id"] == d1["id"]
    assert dd["duplicate_existing"] is True
    assert dd["notes"] == "Strong match for FastAPI"
    assert dd["status"] == "interested"

    # Transition through workflow stages; moving to applied auto-populates applied_date
    for stage in ("applied", "assessment", "interview", "offer"):
        upd = alice.patch(f"/api/applications/{d1['id']}", json={"status": stage})
        assert upd.status_code == 200
        assert upd.json()["status"] == stage
        if stage == "applied":
            assert len(upd.json()["applied_date"]) == 10

    # Second & third applications for filtering, sorting, and response-rate stats
    a2 = alice.post(
        "/api/applications",
        json={
            "title": "Backend Intern",
            "company": "BetaLabs",
            "status": "applied",
            "applied_date": "2026-12-10",
            "deadline_date": "2026-12-20",
            "match_score": 70,
        },
    ).json()
    a3 = alice.post(
        "/api/applications",
        json={
            "title": "Data Intern",
            "company": "GammaCorp",
            "status": "withdrawn",
            "match_score": 60,
        },
    ).json()

    # Filter & sort checks
    listed_deadlines = alice.get("/api/applications", params={"sort": "deadline_asc"}).json()
    assert listed_deadlines[0]["id"] == a2["id"]
    listed_match = alice.get("/api/applications", params={"sort": "match_desc"}).json()
    assert listed_match[0]["id"] == d1["id"]
    listed_search = alice.get("/api/applications", params={"q": "AlphaTech"}).json()
    assert len(listed_search) == 1 and listed_search[0]["id"] == d1["id"]
    listed_withdrawn = alice.get("/api/applications", params={"status": "withdrawn"}).json()
    assert len(listed_withdrawn) == 1 and listed_withdrawn[0]["id"] == a3["id"]

    # Stats check: 3 total, 2 active (offer + applied; withdrawn is inactive), 1 offer, 3 submitted, 1 responded (offer)
    stats = alice.get("/api/applications/stats").json()
    assert stats["total"] == 3
    assert stats["active"] == 2
    assert stats["offers"] == 1
    assert stats["withdrawn"] == 1
    assert stats["submitted_total"] == 3
    assert stats["responded_total"] == 1
    assert stats["response_rate"] == 33.3

    # Bob's stats remain isolated at zero
    bob_stats = bob.get("/api/applications/stats").json()
    assert bob_stats["total"] == 0
    assert bob_stats["response_rate"] == 0.0


def test_phase7_automation_queue_schedule_fallback_and_isolation(monkeypatch):
    # 1. Unauthenticated requests are rejected with 401
    anon = CSRFTestClient(app)
    for method, path, body in (
        ("get", "/api/automation/status", None),
        ("put", "/api/automation/settings", {"enabled": True}),
        ("post", "/api/automation/pause", None),
        ("post", "/api/automation/resume", None),
        ("post", "/api/automation/stop", None),
        ("post", "/api/automation/queue/1/approve", {}),
        ("post", "/api/automation/queue/1/dismiss", None),
    ):
        resp = getattr(anon, method)(path, json=body) if body is not None else getattr(anon, method)(path)
        assert resp.status_code == 401, f"Expected 401 for {method.upper()} {path}"

    alice = CSRFTestClient(app)
    bob = CSRFTestClient(app)
    _register_or_login(alice, "alice-p7@example.test", "alice-p7-pass-123")
    _register_or_login(bob, "bob-p7@example.test", "bob-p7-pass-123")

    # Seed Alice's profile with real skills used during evaluation fallback
    assert alice.put(
        "/api/profile",
        json={
            "name": "Alice",
            "location": "Remote",
            "skills": "Python, FastAPI, SQL, Docker",
            "interests": "backend internship",
            "education": "B.Tech CS 2027",
            "projects": "Built REST APIs with FastAPI and SQL",
            "experience": "Backend open-source contributor using Python and Docker",
        },
    ).status_code == 200

    # Invalid timezone is rejected
    bad_tz = alice.put(
        "/api/automation/settings",
        json={
            "enabled": True,
            "schedule_timezone": "Mars/Olympus_Mons",
        },
    )
    assert bad_tz.status_code == 422

    # Configure Alice's settings with valid schedule & min score
    cfg = alice.put(
        "/api/automation/settings",
        json={
            "enabled": True,
            "paused": False,
            "emergency_stop": False,
            "daily_limit": 5,
            "min_match_score": 40,
            "allowed_locations": "Remote",
            "allowed_roles": "intern",
            "excluded_companies": "BlockedCo",
            "mode": "manual_review_only",
            "default_query": "python backend intern",
            "schedule_frequency": "every_6h",
            "schedule_timezone": "UTC",
        },
    )
    assert cfg.status_code == 200
    assert cfg.json()["schedule_frequency"] == "every_6h"
    assert cfg.json()["default_query"] == "python backend intern"

    # Mock search_jobs_detailed returning 3 jobs (1 excluded company, 2 valid Remote interns + 1 source warning)
    # and mock analyze_job raising RuntimeError to verify deterministic fallback recovery!
    async def fake_search(query: str, limit: int = 10):
        return (
            [
                SimpleNamespace(
                    id="p7-job-1",
                    source="remotive",
                    title="Backend Python Intern",
                    company="Nimbus Systems",
                    location="Remote",
                    url="https://nimbus.example/jobs/1?utm_source=remotive",
                    description="Internship for B.Tech students.\nRequirements: Python, FastAPI, SQL.\nWork Mode: Remote.",
                    tags=["Python", "FastAPI", "SQL"],
                    posted_at="",
                    job_type="internship",
                ),
                SimpleNamespace(
                    id="p7-job-2",
                    source="jobicy",
                    title="Platform Engineering Intern",
                    company="Orbit Cloud",
                    location="Remote",
                    url="https://orbit.example/jobs/2",
                    description="Engineering intern role.\nRequirements: Docker, Python.\nLocation: Remote.",
                    tags=["Docker", "Python"],
                    posted_at="",
                    job_type="internship",
                ),
                SimpleNamespace(
                    id="p7-job-excluded",
                    source="arbeitnow",
                    title="Software Intern",
                    company="BlockedCo",
                    location="Remote",
                    url="https://blocked.example/jobs/3",
                    description="Intern role at excluded org.",
                    tags=["Python"],
                    posted_at="",
                    job_type="internship",
                ),
            ],
            ["Arbeitnow temporarily unavailable; continuing with remaining sources."],
        )

    async def broken_analyze(**kwargs):
        raise RuntimeError("AI quota exhausted")

    monkeypatch.setattr("app.services.automation_service.search_jobs_detailed", fake_search)
    monkeypatch.setattr("app.services.automation_service.analyze_job", broken_analyze)

    run1 = alice.post("/api/automation/run", json={"query": "", "limit": 10})
    assert run1.status_code == 200
    body1 = run1.json()
    assert body1["run"]["status"] == "completed"
    assert body1["run"]["discovered"] == 3
    assert body1["run"]["evaluated"] == 2
    assert body1["run"]["queued"] == 2
    assert body1["run"]["submitted"] == 0
    assert body1["run"]["failed"] == 0

    status = body1["status"]
    assert status["pending_review_count"] == 2
    assert status["new_opportunities_count"] == 2
    assert len(status["review_queue"]) == 2
    assert len(status["recent_runs"]) >= 1
    assert any(log["event"] == "source_warning" for log in status["recent_logs"])
    assert any(log["event"] == "eval_fallback" for log in status["recent_logs"])

    # Verify fallback label, selection_reason, and matched skills are populated honestly
    first_item = next(item for item in status["review_queue"] if item["company"] == "Nimbus Systems")
    second_item = next(item for item in status["review_queue"] if item["company"] == "Orbit Cloud")
    assert first_item["analysis_mode"] == "rule_based"
    assert first_item["match_score"] >= 40
    assert any(s.lower() == "python" for s in first_item["matched_skills"])
    assert "Score" in first_item["selection_reason"]
    assert "Rule-based" in first_item["selection_reason"]

    # Running a second time prevents duplicate queueing even if query params vary on URL
    run2 = alice.post("/api/automation/run", json={"query": "python", "limit": 10})
    assert run2.status_code == 200
    assert run2.json()["run"]["queued"] == 0
    assert alice.get("/api/automation/status").json()["pending_review_count"] == 2

    # Concurrent active run guard skips duplicate overlapping runs for same user
    from app.db import SessionLocal
    from app.models.db_models import AutomationRun, User

    with SessionLocal() as db:
        alice_user = db.query(User).filter(User.email == "alice-p7@example.test").first()
        active_run = AutomationRun(user_id=alice_user.id, kind="manual", status="running")
        db.add(active_run)
        db.commit()
        active_run_id = active_run.id

    try:
        dup_run = alice.post("/api/automation/run", json={"query": "python", "limit": 5})
        assert dup_run.status_code == 200
        assert dup_run.json()["run"]["status"] == "skipped"
        assert "already in progress" in dup_run.json()["run"]["message"].lower()
    finally:
        with SessionLocal() as db:
            row = db.query(AutomationRun).filter(AutomationRun.id == active_run_id).first()
            if row:
                row.status = "completed"
                db.add(row)
                db.commit()

    # Cross-user isolation: Bob cannot see Alice's queue or approve/dismiss her items
    bob_status = bob.get("/api/automation/status").json()
    assert bob_status["pending_review_count"] == 0
    assert bob_status["review_queue"] == []
    assert bob.post(f"/api/automation/queue/{first_item['id']}/approve", json={}).status_code == 404
    assert bob.post(f"/api/automation/queue/{first_item['id']}/dismiss").status_code == 404

    # Alice approves first item -> moves to tracker as 'interested', preserves origin='automation' & score
    approved = alice.post(
        f"/api/automation/queue/{first_item['id']}/approve",
        json={"target_status": "interested", "notes": "Reviewed by Alice"},
    )
    assert approved.status_code == 200
    assert approved.json()["status"] == "approved"

    # Alice dismisses second item -> removed from queue & removes auto-queued placeholder
    dismissed = alice.post(f"/api/automation/queue/{second_item['id']}/dismiss")
    assert dismissed.status_code == 200
    assert dismissed.json()["status"] == "dismissed"

    alice_apps = alice.get("/api/applications").json()
    nimbus_app = next(a for a in alice_apps if a["company"] == "Nimbus Systems")
    assert nimbus_app["status"] == "interested"
    assert nimbus_app["origin"] == "automation"
    assert "Reviewed by Alice" in nimbus_app["notes"]
    assert all(a["company"] != "Orbit Cloud" for a in alice_apps)
    assert alice.get("/api/automation/status").json()["pending_review_count"] == 0

    # Pause / resume / stop lifecycle & manual schedule frequency rejection for scheduled trigger
    assert alice.post("/api/automation/pause").json()["paused"] is True
    paused_run = alice.post("/api/automation/run", json={"query": "python", "limit": 5}).json()["run"]
    assert paused_run["status"] == "skipped"

    resumed = alice.post("/api/automation/resume").json()
    assert resumed["paused"] is False and resumed["emergency_stop"] is False

    stopped = alice.post("/api/automation/stop").json()
    assert stopped["emergency_stop"] is True and stopped["enabled"] is False
    stopped_run = alice.post("/api/automation/run", json={"query": "python", "limit": 5}).json()["run"]
    assert stopped_run["status"] == "stopped"


def test_discover_reliability_cache_expiry_concurrency_malformed_and_recovery(monkeypatch):
    import asyncio
    from datetime import datetime, timedelta, timezone
    import httpx
    from app.db import SessionLocal
    from app.models.db_models import JobSourceState
    from app.routers import jobs as jobs_router
    from app.services import job_service
    from app.services.job_sources.base import SourceSearchResult, SourceStatus
    from app.services.job_sources.common import normalize_url, safe_normalize_items
    from app.services.job_sources.remotive import normalize_remotive

    anon = CSRFTestClient(app)

    # 1. Malformed URLs and malformed individual job items never crash normalization
    assert normalize_url("https://[malformed/intern?utm_source=x") == "https://[malformed/intern?utm_source=x"
    normalized_batch = safe_normalize_items(
        [
            "not-a-dict",
            {"title": "Valid Bad-Tags Intern", "url": "https://example.com/bad-tags", "tags": 12345, "company_name": "SafeOrg"},
            {"title": "", "url": "https://example.com/missing-title"},
        ],
        normalize_remotive,
        "Remotive",
    )
    assert len(normalized_batch) == 1
    assert normalized_batch[0]["title"] == "Valid Bad-Tags Intern"
    assert normalized_batch[0]["tags"] == []

    # 2. Oversized URLs and concurrent duplicate _upsert_jobs batches resolve without IntegrityError
    long_url = "https://tracker.example.com/jobs/" + ("a" * 350)
    oversized_job = {
        "external_id": "id-" + ("x" * 260),
        "source": "remotive",
        "title": "Long Field Intern rec500fix",
        "company": "ScaleCo",
        "location": "Remote, " + ("Country, " * 30),
        "country": "United States",
        "work_mode": "remote",
        "url": long_url,
        "application_url": long_url,
        "description": "Python FastAPI role rec500fix",
        "tags": ["python", "fastapi"],
        "required_skills": ["python"],
        "salary_text": "S" * 340,
        "posted_at": "2026-12-17",
        "job_type": "internship",
        "category": "internship",
    }
    key = job_service.job_dedupe_key("remotive", "Long Field Intern rec500fix", "ScaleCo", long_url)
    assert len(key) <= 300

    with SessionLocal() as db1, SessionLocal() as db2:
        c1, _ = job_service._upsert_jobs(db1, [oversized_job, dict(oversized_job)])
        db1.commit()
        c2, _ = job_service._upsert_jobs(db2, [dict(oversized_job)])
        db2.commit()
        assert c1 == 1 and c2 == 0

    # Clear JobSourceState before adapter lifecycle tests
    with SessionLocal() as db:
        db.query(JobSourceState).delete()
        db.commit()

    calls = {"healthy": 0, "flaky": 0}
    long_location_job = {
        "external_id": "rec-h1",
        "source": "remotive",
        "title": "Backend Intern 100% Remote rec500fix",
        "company": "HealthyCloud",
        "location": "Remote",
        "country": "United States",
        "work_mode": "remote",
        "url": "https://healthycloud.example/jobs/1",
        "application_url": "https://healthycloud.example/jobs/1",
        "description": "Work on APIs with 100% Python coverage.",
        "tags": ["python"],
        "required_skills": ["python"],
        "salary_text": "",
        "posted_at": "2026-12-16",
        "job_type": "internship",
        "category": "internship",
    }

    class HealthyAdapter:
        name = "remotive"
        refresh_after_seconds = 3600

        async def search(self, client, params):
            calls["healthy"] += 1
            await asyncio.sleep(0.02)
            return SourceSearchResult(
                jobs=[dict(long_location_job)],
                status=SourceStatus("remotive", "available", 1, "2026-12-17T00:00:00+00:00"),
            )

    class TimeoutAdapter:
        name = "arbeitnow"
        refresh_after_seconds = 3600

        async def search(self, client, params):
            calls["flaky"] += 1
            return SourceSearchResult(
                status=SourceStatus("arbeitnow", "unavailable", 0, "2026-12-17T00:00:00+00:00", "Arbeitnow timed out; saved listings are still available."),
            )

    class CrashingAdapter:
        name = "jobicy"
        refresh_after_seconds = 3600

        async def search(self, client, params):
            raise httpx.ReadTimeout("simulated timeout")

    monkeypatch.setattr(job_service, "SOURCES", [HealthyAdapter(), TimeoutAdapter(), CrashingAdapter()])

    # 3. Initial public discovery: partial/failed sources do not crash healthy results
    r1 = anon.get("/api/jobs/search", params={"q": "rec500fix", "limit": 2, "page": 1})
    assert r1.status_code == 200
    d1 = r1.json()
    assert d1["total"] == 2  # HealthyCloud + ScaleCo
    assert d1["count"] == 2
    assert any(st["source"] == "remotive" and st["status"] == "available" for st in d1["source_statuses"])
    assert any(st["source"] == "arbeitnow" and st["status"] == "unavailable" for st in d1["source_statuses"])
    assert any(st["source"] == "jobicy" and st["status"] == "unavailable" for st in d1["source_statuses"])

    # 4. Immediate repeated request hits cache (and respects unavailable cooldown without HTTP 500)
    r2 = anon.get("/api/jobs/search", params={"q": "100% rec500fix", "limit": 2, "page": 1})
    assert r2.status_code == 200
    assert r2.json()["total"] == 1
    assert calls["healthy"] == 1
    assert calls["flaky"] == 1

    # 5. Simulate cache expiration (>2h later) & verify clean refresh + pagination + empty query
    with SessionLocal() as db:
        for st in db.query(JobSourceState).all():
            st.last_attempt_at = datetime.now(timezone.utc) - timedelta(hours=3)
            db.add(st)
        db.commit()

    r3 = anon.get("/api/jobs/search", params={"q": "rec500fix", "limit": 1, "page": 2, "sort": "company"})
    assert r3.status_code == 200
    assert r3.json()["total"] == 2 and r3.json()["count"] == 1
    assert calls["healthy"] == 2

    empty_res = anon.get("/api/jobs/search", params={"q": "definitelynotfoundxyz9876", "discover": "false"})
    assert empty_res.status_code == 200
    assert empty_res.json()["total"] == 0 and empty_res.json()["results"] == []

    # 6. All sources unavailable degrades cleanly without fabricating jobs
    class BrokenAdapter:
        def __init__(self, name):
            self.name = name
            self.refresh_after_seconds = 3600

        async def search(self, client, params):
            return SourceSearchResult(
                status=SourceStatus(self.name, "unavailable", 0, "2026-12-17T00:00:00+00:00", f"{self.name} rate-limited (429)."),
            )

    with SessionLocal() as db:
        db.query(JobSourceState).delete()
        db.commit()
    monkeypatch.setattr(job_service, "SOURCES", [BrokenAdapter("remotive"), BrokenAdapter("arbeitnow"), BrokenAdapter("jobicy")])
    all_down = anon.get("/api/jobs/search", params={"q": "rec500fix", "limit": 5})
    assert all_down.status_code == 200
    assert all(st["status"] == "unavailable" for st in all_down.json()["source_statuses"])
    assert all_down.json()["total"] == 2  # still serves real previously saved listings

    # 7. Unexpected exception inside discover_and_store_jobs_with_status falls back cleanly instead of HTTP 500
    async def boom_discover(*args, **kwargs):
        raise RuntimeError("unexpected live discovery crash")

    monkeypatch.setattr(jobs_router, "discover_and_store_jobs_with_status", boom_discover)
    recovered = anon.get("/api/jobs/search", params={"q": "rec500fix", "limit": 5})
    assert recovered.status_code == 200
    assert recovered.json()["total"] == 2
    assert any("RuntimeError" in w for w in recovered.json()["warnings"])


def test_init_db_is_idempotent_with_expression_unique_index():
    from app.db import SessionLocal
    from app.models.db_models import JobListing

    with SessionLocal() as db:
        before = db.query(JobListing).count()
    init_db()
    init_db()
    with SessionLocal() as db:
        assert db.query(JobListing).count() == before


def test_legacy_job_listing_schema_migrates_additively_and_preserves_rows(tmp_path):
    from sqlalchemy import create_engine, inspect as sa_inspect
    from sqlalchemy.orm import Session
    from app.db import _ensure_job_listing_columns

    legacy_engine = create_engine(f"sqlite:///{tmp_path / 'legacy_jobs.db'}")
    with legacy_engine.begin() as conn:
        conn.exec_driver_sql(
            """CREATE TABLE job_listings (
                id INTEGER NOT NULL PRIMARY KEY,
                dedupe_key VARCHAR(300) NOT NULL UNIQUE,
                external_id VARCHAR(200) NOT NULL,
                source VARCHAR(100) NOT NULL,
                title VARCHAR(300) NOT NULL,
                company VARCHAR(300) NOT NULL,
                location VARCHAR(200) NOT NULL,
                url TEXT NOT NULL,
                description TEXT NOT NULL,
                tags TEXT NOT NULL,
                posted_at VARCHAR(100) NOT NULL,
                job_type VARCHAR(100) NOT NULL,
                status VARCHAR(50) NOT NULL,
                match_score INTEGER,
                eligibility VARCHAR(50) NOT NULL,
                evaluation_json TEXT NOT NULL,
                created_at DATETIME NOT NULL,
                updated_at DATETIME NOT NULL
            )"""
        )
        conn.exec_driver_sql(
            "INSERT INTO job_listings (dedupe_key, external_id, source, title, company, location, url, "
            "description, tags, posted_at, job_type, status, eligibility, evaluation_json, created_at, updated_at) "
            "VALUES ('url::https://legacy.example/1', 'legacy-1', 'remotive', 'Legacy Migration Intern legacycol', "
            "'OldCo', 'Remote', 'https://legacy.example/1', 'Python role legacycol', 'python', '2026-01-01', "
            "'internship', 'discovered', '', '{}', '2026-01-01 00:00:00', '2026-01-01 00:00:00')"
        )

    _ensure_job_listing_columns(legacy_engine)
    _ensure_job_listing_columns(legacy_engine)  # idempotent
    columns = {column["name"] for column in sa_inspect(legacy_engine).get_columns("job_listings")}
    for expected in (
        "country", "work_mode", "application_url", "required_skills", "salary_text",
        "discovered_at", "last_seen_at", "expires_at", "is_expired", "category",
    ):
        assert expected in columns

    with Session(legacy_engine) as db:
        results, total = job_service.query_jobs(db, q="legacycol", include_expired=True)
        assert total == 1 and len(results) == 1
        row = results[0]
        assert row.title == "Legacy Migration Intern legacycol"
        assert row.application_url == "https://legacy.example/1"
        assert row.last_seen_at == "2026-01-01T00:00:00"
        assert row.is_expired is False
    legacy_engine.dispose()


def test_discovery_skips_malformed_adapter_jobs_and_reports_cached_status(monkeypatch):
    from app.db import SessionLocal
    from app.models.db_models import JobListing, JobSourceState
    from app.services import job_service
    from app.services.job_sources.base import SourceSearchResult, SourceStatus

    marker = "recmalformed9f3a"
    anon = CSRFTestClient(app)
    calls = {"count": 0}
    valid_job = {
        "external_id": "malformed-ok-1",
        "source": "remotive",
        "title": f"Malformed Guard Intern {marker}",
        "company": "GuardCo",
        "location": "Remote",
        "country": "",
        "work_mode": "remote",
        "url": "https://guard.example/jobs/1",
        "application_url": "https://guard.example/jobs/1",
        "description": "Python API role",
        "tags": ["python"],
        "required_skills": ["python"],
        "salary_text": "",
        "posted_at": "2026-12-17",
        "job_type": "internship",
        "category": "internship",
    }

    class MalformedAdapter:
        name = "remotive"
        refresh_after_seconds = 3600

        async def search(self, client, params):
            calls["count"] += 1
            return SourceSearchResult(
                jobs=["not-a-dict", None, {"title": "Missing URL", "url": ""}, valid_job],
                status=SourceStatus("remotive", "available", 1, "2026-12-17T00:00:00+00:00"),
            )

    with SessionLocal() as db:
        db.query(JobSourceState).delete()
        db.commit()
    monkeypatch.setattr(job_service, "SOURCES", [MalformedAdapter()])
    try:
        first = anon.get("/api/jobs/search", params={"q": marker, "limit": 5})
        assert first.status_code == 200
        body = first.json()
        assert body["total"] == 1 and body["count"] == 1
        assert body["results"][0]["freshness"] == "freshly_fetched"
        assert body["source_statuses"][0]["status"] == "available"
        assert calls["count"] == 1

        second = anon.get("/api/jobs/search", params={"q": marker, "limit": 5})
        assert second.status_code == 200
        assert calls["count"] == 1
        assert second.json()["results"][0]["freshness"] == "previously_stored"
        assert second.json()["source_statuses"][0]["status"] == "cached"

        without_live = anon.get("/api/jobs/search", params={"q": marker, "limit": 5, "discover": "false"})
        assert without_live.status_code == 200
        assert without_live.json()["source_statuses"][0]["status"] == "cached"

        from datetime import datetime, timedelta, timezone
        old = datetime.now(timezone.utc) - timedelta(hours=5)
        now = datetime.now(timezone.utc)
        with SessionLocal() as db:
            state = db.get(JobSourceState, "remotive")
            state.status = "unavailable"
            state.last_success_at = old
            state.last_attempt_at = now
            state.warning = "Remotive timed out"
            db.add(state)
            db.commit()
            status = job_service._status_from_state("remotive", state, cached=True)
            assert status.status == "unavailable"
            assert status.checked_at.startswith(now.date().isoformat())
            assert status.checked_at != old.isoformat()
    finally:
        monkeypatch.undo()
        with SessionLocal() as db:
            db.query(JobListing).filter(JobListing.title.like(f"%{marker}%")).delete(synchronize_session=False)
            db.query(JobSourceState).delete()
            db.commit()


def test_stale_sweep_expires_legacy_null_is_expired_rows():
    from datetime import timedelta
    from app.db import SessionLocal
    from app.models.db_models import JobListing, utcnow
    from app.services import job_service

    marker = "stalelull9f3a"
    with SessionLocal() as db:
        row = JobListing(
            dedupe_key=f"url::https://stale.example/{marker}",
            external_id=marker,
            source="remotive",
            title=f"Stale Legacy Intern {marker}",
            company="OldCo",
            url=f"https://stale.example/{marker}",
            is_expired=None,
            discovered_at=utcnow() - timedelta(days=60),
            last_seen_at=utcnow() - timedelta(days=60),
        )
        db.add(row)
        db.commit()
        row_id = row.id
        job_service._upsert_jobs(db, [])
        db.commit()
        db.expire_all()
        refreshed = db.get(JobListing, row_id)
        assert refreshed is not None and refreshed.is_expired is True
        db.delete(refreshed)
        db.commit()


def test_concurrent_discovery_serializes_fetch_and_stores_single_row(monkeypatch):
    from app.db import SessionLocal
    from app.models.db_models import JobListing, JobSourceState
    from app.services import job_service
    from app.services.job_sources.base import SourceSearchResult, SourceStatus

    marker = "recconcurrent9f3a"
    calls = {"count": 0}
    job = {
        "external_id": "concurrent-1",
        "source": "remotive",
        "title": f"Concurrent Intern {marker}",
        "company": "RaceCo",
        "location": "Remote",
        "country": "",
        "work_mode": "remote",
        "url": "https://race.example/jobs/1",
        "application_url": "https://race.example/jobs/1",
        "description": "Python role",
        "tags": ["python"],
        "required_skills": ["python"],
        "salary_text": "",
        "posted_at": "2026-12-17",
        "job_type": "internship",
        "category": "internship",
    }

    class SlowAdapter:
        name = "remotive"
        refresh_after_seconds = 3600

        async def search(self, client, params):
            calls["count"] += 1
            await asyncio.sleep(0.05)
            return SourceSearchResult(
                jobs=[dict(job)],
                status=SourceStatus("remotive", "available", 1, "2026-12-17T00:00:00+00:00"),
            )

    with SessionLocal() as db:
        db.query(JobSourceState).delete()
        db.commit()
    monkeypatch.setattr(job_service, "SOURCES", [SlowAdapter()])

    async def run_concurrent():
        async def one():
            with SessionLocal() as db:
                return await job_service.discover_and_store_jobs_with_status(db, query=marker, limit=5)

        return await asyncio.gather(*(one() for _ in range(4)))

    try:
        results = asyncio.run(run_concurrent())
        assert calls["count"] == 1
        assert sum(item[0] for item in results) == 1
        with SessionLocal() as db:
            stored = db.query(JobListing).filter(JobListing.title.like(f"%{marker}%")).all()
            assert len(stored) == 1
    finally:
        monkeypatch.undo()
        with SessionLocal() as db:
            db.query(JobListing).filter(JobListing.title.like(f"%{marker}%")).delete(synchronize_session=False)
            db.query(JobSourceState).delete()
            db.commit()


# ---------------------------------------------------------------------------
# CSRF synchronizer-token security tests (session-bound tokens)
# ---------------------------------------------------------------------------

def _csrf_client_for(email: str, password: str):
    """Create an isolated client with its own authenticated session."""
    fresh = TestClient(app)
    reg = fresh.post("/api/auth/register", json={"email": email, "password": password})
    if reg.status_code == 409:
        reg = fresh.post("/api/auth/login", json={"email": email, "password": password})
    assert reg.status_code == 200, reg.text
    assert fresh.cookies.get("ih_session")
    token_res = fresh.get("/api/csrf-token")
    assert token_res.status_code == 200
    return fresh, token_res.json()["csrf_token"]


def test_csrf_two_sessions_are_bound_to_their_own_tokens():
    client_a, token_a = _csrf_client_for("csrf-a@example.test", "csrf-pass-12345")
    client_b, token_b = _csrf_client_for("csrf-b@example.test", "csrf-pass-12345")
    assert token_a and token_b and token_a != token_b

    # Valid token with its own session -> accepted.
    ok_a = client_a.put("/api/profile", json={"name": "A"}, headers={"X-CSRF-Token": token_a})
    assert ok_a.status_code == 200
    ok_b = client_b.put("/api/profile", json={"name": "B"}, headers={"X-CSRF-Token": token_b})
    assert ok_b.status_code == 200

    # Session A's token with session B's cookie -> 403.
    cross = client_b.put("/api/profile", json={"name": "B2"}, headers={"X-CSRF-Token": token_a})
    assert cross.status_code == 403

    # Random 64-char token with a valid session -> 403.
    random_token = "A" * 64
    assert random_token not in (token_a, token_b)
    rand = client_a.put("/api/profile", json={"name": "A2"}, headers={"X-CSRF-Token": random_token})
    assert rand.status_code == 403

    # Missing token -> 403.
    missing = client_a.put("/api/profile", json={"name": "A3"})
    assert missing.status_code == 403
    assert "X-CSRF-Token" in missing.json()["detail"]

    # Non-alphanumeric token -> 403.
    bad_fmt = client_a.put("/api/profile", json={"name": "A4"}, headers={"X-CSRF-Token": "!@#" * 21 + "x"})
    assert bad_fmt.status_code == 403

    # Safe method does not need a token.
    assert client_a.get("/api/auth/me").status_code == 200


def test_csrf_session_rotation_invalidates_previous_token():
    email = "csrf-rotate@example.test"
    password = "csrf-pass-12345"
    client, old_token = _csrf_client_for(email, password)

    # Re-login rotates the session cookie.
    relogin = client.post("/api/auth/login", json={"email": email, "password": password})
    assert relogin.status_code == 200
    new_cookie = client.cookies.get("ih_session")
    assert new_cookie

    # The old token is not bound to the new session -> 403.
    rotated = client.put("/api/profile", json={"name": "Rotated"}, headers={"X-CSRF-Token": old_token})
    assert rotated.status_code == 403

    # Fetching a new token binds it to the new session and works.
    new_token = client.get("/api/csrf-token").json()["csrf_token"]
    assert new_token != old_token
    ok = client.put("/api/profile", json={"name": "Rotated"}, headers={"X-CSRF-Token": new_token})
    assert ok.status_code == 200


def test_csrf_logout_requires_valid_token_and_invalidates_session():
    client, token = _csrf_client_for("csrf-logout@example.test", "csrf-pass-12345")

    # Logout without token -> 403, session still valid.
    no_token = client.post("/api/auth/logout")
    assert no_token.status_code == 403
    assert client.get("/api/auth/me").status_code == 200

    # Logout with wrong token -> 403.
    wrong = client.post("/api/auth/logout", headers={"X-CSRF-Token": "B" * 64})
    assert wrong.status_code == 403
    assert client.get("/api/auth/me").status_code == 200

    # Logout with valid token -> 200 and session is revoked.
    out = client.post("/api/auth/logout", headers={"X-CSRF-Token": token})
    assert out.status_code == 200
    assert client.get("/api/auth/me").status_code == 401
    assert client.get("/api/profile").status_code == 401
