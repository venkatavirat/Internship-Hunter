"""API smoke test against a running backend. Run with a disposable DATABASE_URL.

Transport-level retries make the script tolerant of transient local connection resets.
"""

import base64
import os
import time
import uuid

import httpx

BASE = os.getenv("API_BASE_URL", "http://127.0.0.1:8000").rstrip("/")
client = httpx.Client(base_url=BASE, timeout=120.0)

_smoke_user = os.getenv("SMOKE_USER", "")
_smoke_pass = os.getenv("SMOKE_PASS", "")
if _smoke_user and _smoke_pass:
    token = base64.b64encode(f"{_smoke_user}:{_smoke_pass}".encode()).decode()
    client.headers["Authorization"] = f"Basic {token}"


def call(method: str, path: str, **kwargs) -> httpx.Response:
    last_error = None
    for attempt in range(3):
        try:
            return client.request(method, path, **kwargs)
        except httpx.TransportError as exc:
            last_error = exc
            if attempt < 2:
                time.sleep(1.0 + attempt)
    raise SystemExit(f"FAIL {method} {path}: transport error after 3 attempts ({type(last_error).__name__})")


def check(name, response, expected=200):
    if response.status_code != expected:
        raise SystemExit(f"FAIL {name}: expected {expected}, got {response.status_code}: {response.text[:300]}")
    print(f"PASS {name}")


def ensure_no_secret(text: str):
    for key_name in ("GEMINI_API_KEY", "LITELLM_MASTER_KEY"):
        value = os.getenv(key_name, "")
        if value and value in text:
            raise SystemExit(f"FAIL: response contained {key_name}")


def main():
    health = call("GET", "/api/health")
    check("health", health)
    health_data = health.json()
    assert health_data["status"] == "ok"
    ensure_no_secret(health.text)
    print(f"INFO ai_mode={health_data['ai_mode']}")

    profile_payload = {
        "name": "Smoke Test User",
        "email": "smoke@example.com",
        "location": "Remote",
        "education": "BSc Computer Science",
        "skills": "Python, SQL, FastAPI",
        "interests": "backend internships",
        "resume_text": "Built Python APIs with FastAPI and SQL for a university project.",
    }
    profile = call("PUT", "/api/profile", json=profile_payload)
    check("profile save", profile)
    profile_get = call("GET", "/api/profile")
    check("profile load", profile_get)
    assert profile_get.json()["skills"] == profile_payload["skills"]
    ensure_no_secret(profile_get.text)

    jobs = call("GET", "/api/jobs/search", params={"q": "python intern", "limit": 3})
    check("job discovery", jobs)
    assert jobs.json()["count"] > 0
    ensure_no_secret(jobs.text)
    print(f"INFO jobs={jobs.json()['count']}")

    jd = "We are hiring a Python engineering intern to build REST APIs with FastAPI and SQL."
    analysis = call(
        "POST",
        "/api/analyze",
        json={
            "job_description": jd,
            "resume_text": profile_payload["resume_text"],
            "skills": profile_payload["skills"],
            "interests": profile_payload["interests"],
        },
    )
    check("job analysis (real AI)", analysis)
    analysis_data = analysis.json()
    assert 0 <= analysis_data["suitability"]["score"] <= 100
    assert isinstance(analysis_data["suitability"]["strengths"], list)
    assert isinstance(analysis_data["suitability"]["gaps"], list)
    assert isinstance(analysis_data["suitability"]["recommendations"], list)
    ensure_no_secret(analysis.text)
    print(f"INFO analysis_model={analysis_data['model_used']} score={analysis_data['suitability']['score']}")

    resume = call(
        "POST",
        "/api/resume/assist",
        json={"job_description": jd, "resume_text": profile_payload["resume_text"], "target_role": "Backend Intern"},
    )
    check("resume assistance (real AI)", resume)
    resume_data = resume.json()
    assert resume_data["tailored_summary"]
    assert isinstance(resume_data["suggested_bullets"], list)
    ensure_no_secret(resume.text)
    print(f"INFO resume_model={resume_data['model_used']}")

    extracted = call(
        "POST",
        "/api/resume/extract",
        files={"file": ("smoke_resume.txt", profile_payload["resume_text"].encode(), "text/plain")},
    )
    check("resume extraction", extracted)
    assert "Python" in extracted.json()["text"]
    ensure_no_secret(extracted.text)

    marker = uuid.uuid4().hex[:8]
    created = call(
        "POST",
        "/api/applications",
        json={
            "job_id": f"smoke-{marker}",
            "source": "smoke",
            "title": f"Smoke Intern {marker}",
            "company": "Smoke Co",
            "status": "saved",
            "notes": "Created by smoke test",
            "job_description": jd,
            "match_score": analysis_data["suitability"]["score"],
        },
    )
    check("application create", created)
    app_id = created.json()["id"]
    listed = call("GET", "/api/applications")
    check("application list", listed)
    assert any(a["id"] == app_id for a in listed.json())
    single = call("GET", f"/api/applications/{app_id}")
    check("application get", single)
    patched = call("PATCH", f"/api/applications/{app_id}", json={"status": "applied", "notes": "Applied in smoke test"})
    check("application update", patched)
    assert patched.json()["status"] == "applied"
    deleted = call("DELETE", f"/api/applications/{app_id}")
    check("application delete", deleted)
    assert call("GET", f"/api/applications/{app_id}").status_code == 404

    print("SMOKE OK")


if __name__ == "__main__":
    try:
        main()
    finally:
        client.close()
