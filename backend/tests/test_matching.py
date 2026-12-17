import asyncio

import pytest
from sqlalchemy import create_engine, inspect
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.db import Base, _ensure_match_result_schema
from app.models.db_models import Application, JobListing, MatchResult, Profile, ProfileExtra

from app.services.matching_service import (
    ALGORITHM_VERSION,
    compute_match,
    job_fingerprint,
    profile_fingerprint,
)


COMPLETE_PROFILE = {
    "name": "Alex",
    "location": "Bangalore",
    "education": "B.Tech Computer Science",
    "skills": "Python, FastAPI, SQL, React",
    "interests": "remote",
    "resume_text": "Backend intern with Python and SQL experience",
    "projects": "Built a FastAPI inventory API using Python and SQL",
    "experience": "Software intern building Python REST APIs",
    "certifications": "Python certificate",
}

JOB = {
    "title": "Backend Engineering Intern",
    "description": "Required: Python and SQL. Preferred: Docker and React. Work remotely.",
    "location": "Bangalore",
    "country": "India",
    "work_mode": "remote",
    "required_skills": ["Python", "SQL"],
    "tags": ["Docker", "React"],
    "category": "internship",
}


def test_complete_profile_scores_and_populates_evidence():
    result = compute_match(COMPLETE_PROFILE, JOB)
    assert 0 <= result["overall_score"] <= 100
    assert "python" in [s.lower() for s in result["matching_skills"]]
    assert result["relevant_projects"]
    assert result["relevant_experience"]
    assert result["confidence"]["profile_completeness"] > 0.5
    assert all(component["matched"] is not None for component in result["score_breakdown"])
    assert result["method"] == ALGORITHM_VERSION


def test_empty_profile_is_insufficient_and_never_matches():
    result = compute_match({}, {"title": "Python Intern", "description": "Required: Python.", "required_skills": ["Python"]})
    assert result["match_category"] == "insufficient_data"
    assert result["matching_skills"] == []
    assert result["missing_required_skills"] == []
    assert next(c for c in result["score_breakdown"] if c["key"] == "required_technical_skills")["points_earned"] == 0


def test_incomplete_profile_reports_missing_candidate_data():
    result = compute_match({"skills": "Python"}, JOB)
    assert result["insufficient_data"]["candidate"]
    assert result["confidence"]["profile_completeness"] < 1.0


def test_missing_required_and_preferred_skills_are_distinct():
    result = compute_match(COMPLETE_PROFILE, {
        **JOB,
        "description": "Required: Python, Java, and SQL. Preferred: Docker and Kubernetes.",
        "required_skills": ["Python", "Java"],
        "tags": ["Docker", "Kubernetes"],
    })
    assert "Java" in result["missing_required_skills"]
    assert "Docker" in result["missing_preferred_skills"]
    assert "Kubernetes" in result["missing_preferred_skills"]


def test_unknown_job_requirements_are_not_failed_requirements():
    result = compute_match(COMPLETE_PROFILE, {"title": "Intern", "description": "", "required_skills": [], "tags": []})
    required = next(c for c in result["score_breakdown"] if c["key"] == "required_technical_skills")
    assert required["status"] == "insufficient_job_data"
    assert required["points_earned"] == 0


def test_contextual_mentions_and_tags_are_not_classified_as_requirements():
    result = compute_match(
        COMPLETE_PROFILE,
        {
            "title": "Backend Intern",
            "description": "Our team uses Python. React is a plus for some projects.",
            "required_skills": ["Python", "React"],
            "tags": ["Python", "React"],
        },
    )
    required = next(c for c in result["score_breakdown"] if c["key"] == "required_technical_skills")
    preferred = next(c for c in result["score_breakdown"] if c["key"] == "preferred_skills")
    assert required["status"] == "insufficient_job_data"
    assert preferred["status"] == "insufficient_job_data"
    assert result["matching_skills"] == []


def test_skill_matching_does_not_confuse_java_with_javascript_or_location():
    result = compute_match(
        {"location": "Java City", "interests": "JavaScript", "skills": "JavaScript"},
        {"title": "Engineer", "description": "Required: Java.", "required_skills": ["Java"]},
    )
    assert result["matching_skills"] == []
    assert result["missing_required_skills"] == ["Java"]


def test_eligibility_concerns_require_manual_verification():
    job = {**JOB, "description": JOB["description"] + " Work authorization required. Currently enrolled students preferred."}
    result = compute_match(COMPLETE_PROFILE, job)
    assert result["eligibility_concerns"]
    eligibility = next(c for c in result["score_breakdown"] if c["key"] == "internship_eligibility")
    assert eligibility["status"] == "insufficient_candidate_data"
    assert eligibility["points_earned"] == 0
    assert all("verify" in item.lower() or "confirm" in item.lower() or "check" in item.lower() or "enrollment" in item.lower() or "manual" in item.lower() for item in result["eligibility_concerns"])


def test_score_is_bounded_and_explanation_has_no_guarantee():
    result = compute_match(COMPLETE_PROFILE, JOB)
    assert 0 <= result["overall_score"] <= 100
    assert "guarantee" in result["explanation"].lower()


def test_profile_and_job_fingerprints_change_and_repeat():
    first_profile = profile_fingerprint(COMPLETE_PROFILE)
    changed_profile = dict(COMPLETE_PROFILE, skills="Java")
    assert first_profile != profile_fingerprint(changed_profile)
    assert first_profile == profile_fingerprint(COMPLETE_PROFILE)

    first_job = job_fingerprint(JOB)
    assert first_job != job_fingerprint({**JOB, "description": "Updated Java internship description"})
    assert first_job == job_fingerprint(JOB)


def test_ai_unconfigured_fallback(monkeypatch):
    from app.services import matching_service

    class Settings:
        gemini_api_key = ""
        openrouter_api_key = ""
        openrouter_enabled = False
        nvidia_api_key = ""
        nvidia_enabled = False
        nvidia_free_tier_confirmed = False
        ollama_enabled = False
        litellm_enabled = False
        litellm_master_key = ""

    monkeypatch.setattr(matching_service, "get_settings", lambda: Settings())
    result = asyncio.run(matching_service.maybe_enhance_with_ai(compute_match(COMPLETE_PROFILE, JOB), profile=COMPLETE_PROFILE, job=JOB))
    assert result["ai_used"] is False
    assert result["ai_status"] == "not_configured"
    assert 0 <= result["overall_score"] <= 100


def test_ai_provider_failure_uses_deterministic_result(monkeypatch):
    from app.services import matching_service
    from app.services.ai_errors import AIServiceError

    class Settings:
        gemini_api_key = "configured"
        openrouter_api_key = ""
        openrouter_enabled = False
        nvidia_api_key = ""
        nvidia_enabled = False
        nvidia_free_tier_confirmed = False
        ollama_enabled = False
        litellm_enabled = False
        litellm_master_key = ""

    async def fail(*args, **kwargs):
        raise AIServiceError("free provider unavailable")

    monkeypatch.setattr(matching_service, "get_settings", lambda: Settings())
    monkeypatch.setattr(matching_service, "chat_json_with_meta", fail)
    base = compute_match(COMPLETE_PROFILE, JOB)
    result = asyncio.run(matching_service.maybe_enhance_with_ai(base, profile=COMPLETE_PROFILE, job=JOB))
    assert result["overall_score"] == base["overall_score"]
    assert result["ai_status"] == "unavailable"
    assert result["ai_used"] is False


def test_ai_response_validation_fails_closed(monkeypatch):
    from app.services import matching_service
    from app.services.ai_errors import AIServiceError

    class Settings:
        gemini_api_key = "configured"
        openrouter_api_key = ""
        openrouter_enabled = False
        nvidia_api_key = ""
        nvidia_enabled = False
        nvidia_free_tier_confirmed = False
        ollama_enabled = False
        litellm_enabled = False
        litellm_master_key = ""

    async def invalid_response(*args, **kwargs):
        kwargs["validator"]({"explanation": ["not a string"], "eligibility_concerns": [], "evidence": []})
        raise AssertionError("Invalid response should fail schema validation.")

    monkeypatch.setattr(matching_service, "get_settings", lambda: Settings())
    monkeypatch.setattr(matching_service, "chat_json_with_meta", invalid_response)
    base = compute_match(COMPLETE_PROFILE, JOB)
    result = asyncio.run(matching_service.maybe_enhance_with_ai(base, profile=COMPLETE_PROFILE, job=JOB))
    assert result["overall_score"] == base["overall_score"]
    assert result["ai_status"] == "unavailable"


def test_ai_response_cannot_change_deterministic_score():
    from app.services.matching_service import merge_ai_explanation

    base = compute_match(COMPLETE_PROFILE, JOB)
    merged = merge_ai_explanation(base, {
        "explanation": "Review the evidence.",
        "eligibility_concerns": ["Verify work authorization"],
        "evidence": [{"label": "AI note", "value": "The profile appears relevant."}],
        "overall_score": 99,
        "match_category": "strong_match",
    })
    assert merged["overall_score"] == base["overall_score"]
    assert merged["match_category"] == base["match_category"]
    assert merged["weights"] == base["weights"]
    assert merged["eligibility_concerns"] == base["eligibility_concerns"]


def _cache_session():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    session = Session(engine)
    session.add(Profile(name="Alex", location="Bangalore", education="B.Tech", skills="Python, SQL", resume_text="Python intern"))
    session.flush()
    session.add(ProfileExtra(profile_id=1, projects="FastAPI project", experience="Python intern"))
    session.add(JobListing(
        source="test",
        external_id="test-external-1",
        title="Python Intern",
        company="Acme",
        location="Bangalore",
        country="India",
        work_mode="remote",
        description="Required Python and SQL",
        tags="Docker,React",
        required_skills="Python,SQL",
        category="internship",
        url="https://example.com/job",
        dedupe_key="test-cache-job",
    ))
    session.commit()
    return session


def test_cache_hit_profile_invalidation_job_invalidation_and_force_refresh():
    from app.services.match_service import match_job

    session = _cache_session()
    job_id = session.query(JobListing).first().id
    first = asyncio.run(match_job(session, job_id=job_id, force_refresh=False, use_ai=False))
    assert first.cached is False
    hit = asyncio.run(match_job(session, job_id=job_id, force_refresh=False, use_ai=False))
    assert hit.cached is True
    assert session.query(MatchResult).count() >= 1

    refreshed = asyncio.run(match_job(session, job_id=job_id, force_refresh=True, use_ai=False))
    assert refreshed.cached is False

    profile = session.query(Profile).first()
    profile.skills = "Python, SQL, Java"
    session.commit()
    invalidated = asyncio.run(match_job(session, job_id=job_id, force_refresh=False, use_ai=False))
    assert invalidated.cached is False
    assert invalidated.profile_fingerprint != first.profile_fingerprint

    job = session.query(JobListing).first()
    job.description = "Required Python, Java and Kubernetes"
    job.required_skills = '["Python", "Java", "Kubernetes"]'
    session.commit()
    job_invalidated = asyncio.run(match_job(session, job_id=job_id, force_refresh=False, use_ai=False))
    assert job_invalidated.cached is False
    assert job_invalidated.job_fingerprint != invalidated.job_fingerprint


def test_matching_score_updates_the_existing_tracker_record_including_on_cache_hit():
    from app.services.match_service import match_job

    session = _cache_session()
    job = session.query(JobListing).first()
    application = Application(
        job_id=job.external_id,
        source=job.source,
        title=job.title,
        url=job.url,
        status="saved",
    )
    external_id_application = Application(
        job_id=job.external_id,
        source=job.source,
        title=job.title,
        url="",
        status="saved",
    )
    session.add_all([application, external_id_application])
    session.commit()

    first = asyncio.run(match_job(session, job_id=job.id, use_ai=False))
    assert application.match_score == first.overall_score
    assert external_id_application.match_score == first.overall_score

    application.match_score = None
    external_id_application.match_score = None
    session.commit()
    cached = asyncio.run(match_job(session, job_id=job.id, use_ai=False))
    assert cached.cached is True
    assert application.match_score == cached.overall_score
    assert external_id_application.match_score == cached.overall_score


def test_corrupt_match_cache_surfaces_refresh_error_instead_of_a_fabricated_result():
    from app.services.match_service import match_job

    session = _cache_session()
    job = session.query(JobListing).first()
    asyncio.run(match_job(session, job_id=job.id, use_ai=False))
    cached_row = session.query(MatchResult).filter_by(job_id=job.id).one()
    cached_row.result_json = "not-json"
    session.commit()

    with pytest.raises(RuntimeError, match="force a refresh"):
        asyncio.run(match_job(session, job_id=job.id, use_ai=False))

    from types import SimpleNamespace
    from fastapi import HTTPException

    from app.models.schemas import JobMatchRequest
    from app.routers.jobs import jobs_match_one

    with pytest.raises(HTTPException) as error:
        asyncio.run(jobs_match_one(job.id, JobMatchRequest(use_ai=False), current_user=SimpleNamespace(id=None), db=session))
    assert error.value.status_code == 409
    assert "force a refresh" in error.value.detail


def test_cache_upgrade_from_deterministic_to_ai_explanation(monkeypatch):
    from app.services import match_service

    session = _cache_session()
    job_id = session.query(JobListing).first().id
    deterministic = asyncio.run(match_service.match_job(session, job_id=job_id, use_ai=False))
    assert deterministic.ai_status == "skipped"

    async def enhanced(base, *, profile, job):
        return {**base, "ai_used": True, "ai_status": "used", "ai_note": ""}

    monkeypatch.setattr(match_service, "maybe_enhance_with_ai", enhanced)
    upgraded = asyncio.run(match_service.match_job(session, job_id=job_id, use_ai=True))
    assert upgraded.ai_status == "used"
    assert upgraded.ai_used is True
    assert upgraded.cached is False


def test_legacy_algorithm_cache_is_not_reused():
    from app.services.match_service import _get_profile, _job_dict, match_job
    from app.services.matching_service import job_fingerprint

    session = _cache_session()
    job = session.query(JobListing).first()
    job_id = job.id
    profile, profile_fp = _get_profile(session)
    legacy = MatchResult(
        job_id=job_id,
        profile_fingerprint=profile_fp,
        job_fingerprint=job_fingerprint(_job_dict(job)),
        algorithm_version="deterministic_v1",
        overall_score=99,
        match_category="strong_match",
        result_json='{"job_id": 1, "overall_score": 99, "match_category": "strong_match"}',
    )
    session.add(legacy)
    session.commit()
    current = asyncio.run(match_job(session, job_id=job_id, use_ai=False))
    assert current.method == ALGORITHM_VERSION
    assert current.overall_score != 99


def test_legacy_match_cache_schema_migrates_additively_and_enforces_unique_key():
    engine = create_engine("sqlite:///:memory:")
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "CREATE TABLE match_results ("
            "id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL, "
            "profile_fingerprint VARCHAR(64) NOT NULL, "
            "job_fingerprint VARCHAR(64) NOT NULL)"
        )
    _ensure_match_result_schema(engine)
    columns = {column["name"] for column in inspect(engine).get_columns("match_results")}
    assert "algorithm_version" in columns
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "INSERT INTO match_results (job_id, profile_fingerprint, job_fingerprint, algorithm_version) "
            "VALUES (1, 'profile', 'job', 'v1')"
        )
        try:
            connection.exec_driver_sql(
                "INSERT INTO match_results (job_id, profile_fingerprint, job_fingerprint, algorithm_version) "
                "VALUES (1, 'profile', 'job', 'v1')"
            )
        except IntegrityError:
            pass
        else:
            raise AssertionError("Cache key uniqueness was not enforced.")


def test_multiline_requirements_and_malformed_jd_matching():
    multiline_job = {
        "title": "Software Engineering Intern",
        "description": (
            "<div><h2>About</h2><p>Join our team.</p>"
            "<p>Requirements:</p>"
            "<p>- Python and FastAPI</p>"
            "<p>- SQL</p>"
            "<p>Preferred:</p>"
            "<p>- Docker</p></div>"
        ),
        "work_mode": "remote",
    }
    strong = compute_match(COMPLETE_PROFILE, multiline_job)
    assert strong["match_category"] == "strong_match"
    assert strong["overall_score"] >= 75
    assert "python" in [s.lower() for s in strong["matching_skills"]]
    assert "docker" in [s.lower() for s in strong["missing_preferred_skills"]]

    weak = compute_match(
        {
            "name": "Java Student",
            "skills": "Java, Spring",
            "education": "B.Tech",
            "projects": "Java CLI app",
            "experience": "Tutor",
            "location": "Delhi",
            "interests": "onsite",
        },
        multiline_job,
    )
    assert weak["match_category"] in {"weak_match", "partial_match"}
    assert weak["overall_score"] < strong["overall_score"]
    assert "python" in [s.lower() for s in weak["missing_required_skills"]]

    malformed = compute_match(COMPLETE_PROFILE, {"title": "", "description": "<<<broken>>> ??? !!!"})
    assert 0 <= malformed["overall_score"] <= 100
    assert malformed["confidence"]["job_completeness"] < 0.5
