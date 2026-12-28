import asyncio
import base64
import io
import uuid
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from urllib.parse import parse_qs, urlparse

from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
import httpx
from sqlalchemy.orm import Session

# Ensure the shared isolated test DB/app setup from test_api runs first.
from tests.test_api import client as shared_client, CSRFTestClient  # noqa: F401
from app.db import SessionLocal
from app.main import app
from app.models.db_models import (
    Application,
    ApplicationEvent,
    EmailAccount,
    EmailMessage,
    EmailSyncRun,
)
from app.services import email_service, token_crypto
from app.services.email_classifier import classify_email


def _new_client() -> TestClient:
    client = CSRFTestClient(app)
    email = f"lifecycle-{uuid.uuid4().hex[:10]}@example.test"
    res = client.post("/api/auth/register", json={"email": email, "password": "test-pass-12345"})
    assert res.status_code == 200, res.text
    return client


def _oauth_settings():
    key = Fernet.generate_key().decode()
    return SimpleNamespace(
        gmail_client_id="test-gmail-client",
        gmail_client_secret="test-gmail-secret",
        outlook_client_id="test-outlook-client",
        outlook_client_secret="test-outlook-secret",
        outlook_tenant="common",
        oauth_redirect_base="https://api.example.test",
        email_token_encryption_key=key,
        email_sync_max_messages=50,
        frontend_origin="http://localhost:5173",
        frontend_origins="http://localhost:5173",
    )


_TEST_OAUTH_SETTINGS = _oauth_settings()


def _patch_oauth(monkeypatch, settings=None):
    settings = settings or _TEST_OAUTH_SETTINGS
    monkeypatch.setattr(email_service, "get_settings", lambda: settings)
    monkeypatch.setattr(token_crypto, "get_settings", lambda: settings)
    return settings


def _connect_account(client: TestClient, monkeypatch, provider: str, address: str) -> int:
    settings = _TEST_OAUTH_SETTINGS
    _patch_oauth(monkeypatch, settings)
    connect = client.post(f"/api/emails/connect/{provider}")
    assert connect.status_code == 200, connect.text
    body = connect.json()
    assert body["authorization_url"].startswith("https://")
    assert "readonly" in " ".join(body["scopes"]).lower() or "mail.read" in " ".join(body["scopes"]).lower()
    state = parse_qs(urlparse(body["authorization_url"]).query)["state"][0]

    async def fake_exchange(provider_name, code, redirect_uri):
        assert provider_name == provider
        assert code == "test-code"
        return {
            "access_token": f"access-secret-{uuid.uuid4().hex}",
            "refresh_token": f"refresh-secret-{uuid.uuid4().hex}",
            "expires_in": 3600,
            "scope": "https://www.googleapis.com/auth/gmail.readonly" if provider == "gmail" else "Mail.Read",
        }

    async def fake_identity(provider_name, access_token):
        assert access_token.startswith("access-secret-")
        return address

    monkeypatch.setattr(email_service, "exchange_code_for_tokens", fake_exchange)
    monkeypatch.setattr(email_service, "fetch_account_email", fake_identity)
    callback = client.get(
        f"/api/emails/oauth/{provider}/callback?state={state}&code=test-code",
        follow_redirects=False,
    )
    assert callback.status_code == 302
    assert "email_connected=1" in callback.headers["location"]
    accounts = client.get("/api/emails/accounts").json()
    match = next(a for a in accounts if a["email_address"] == address)
    return match["id"]


def _payload(
    pid: str,
    subject: str,
    body: str,
    *,
    imid: str | None = None,
    sender: str = "Acme Careers <careers@acme.example>",
    sender_name: str = "Acme Careers",
    received: str = "2026-12-15T10:00:00Z",
    thread: str = "thread-1",
):
    return {
        "provider_message_id": pid,
        "internet_message_id": imid or f"<{pid}@example.test>",
        "thread_id": thread,
        "sender": sender,
        "sender_name": sender_name,
        "subject": subject,
        "received_at": received,
        "body_text": body,
        "snippet": body[:200],
    }


def _fake_fetch(monkeypatch, payloads):
    async def fake(account, token, max_messages=None):
        return list(payloads), "gmail_history", "cursor-1"

    monkeypatch.setattr(email_service, "fetch_messages_for_account", fake)


def test_token_storage_is_encrypted_and_oauth_state_is_one_time(monkeypatch):
    client = _new_client()
    settings = _oauth_settings()
    _patch_oauth(monkeypatch, settings)
    connect = client.post("/api/emails/connect/gmail")
    assert connect.status_code == 200
    body = connect.json()
    state = parse_qs(urlparse(body["authorization_url"]).query)["state"][0]
    assert body["provider"] == "gmail"
    assert "prompt=consent" in body["authorization_url"]
    assert "access_type=offline" in body["authorization_url"]
    assert body["redirect_uri"] == "https://api.example.test/api/emails/oauth/gmail/callback"

    async def fake_exchange(provider, code, redirect_uri):
        return {
            "access_token": "plain-access-token-very-secret",
            "refresh_token": "plain-refresh-token-very-secret",
            "expires_in": 3600,
        }

    async def fake_identity(provider, token):
        return "candidate@example.test"

    monkeypatch.setattr(email_service, "exchange_code_for_tokens", fake_exchange)
    monkeypatch.setattr(email_service, "fetch_account_email", fake_identity)
    callback = client.get(
        f"/api/emails/oauth/gmail/callback?state={state}&code=abc",
        follow_redirects=False,
    )
    assert callback.status_code == 302
    assert "email_connected=1" in callback.headers["location"]

    with SessionLocal() as db:
        account = db.query(EmailAccount).filter(EmailAccount.email_address == "candidate@example.test").order_by(EmailAccount.id.desc()).first()
        assert account is not None
        assert "plain-access-token" not in account.encrypted_access_token
        assert "plain-refresh-token" not in account.encrypted_refresh_token
        assert token_crypto.decrypt_secret(account.encrypted_access_token) == "plain-access-token-very-secret"
        assert token_crypto.decrypt_secret(account.encrypted_refresh_token) == "plain-refresh-token-very-secret"

    replay = client.get(
        f"/api/emails/oauth/gmail/callback?state={state}&code=abc",
        follow_redirects=False,
    )
    assert replay.status_code == 302
    assert "email_error=" in replay.headers["location"]
    denied = client.get(
        "/api/emails/oauth/gmail/callback?error=access_denied&state=whatever",
        follow_redirects=False,
    )
    assert denied.status_code == 302
    assert "email_error=" in denied.headers["location"]


def test_classifier_separates_real_application_events_from_job_alerts():
    confirmation = classify_email(
        subject="Thank you for applying to Acme",
        body="Thank you for applying to Acme for the Backend Intern position. Application date: 2026-12-15. View role: https://acme.example/jobs/backend-intern?utm_source=mail",
        sender="careers@acme.example",
        sender_name="Acme Careers",
    )
    assert confirmation["classification"] == "application_confirmation"
    assert confirmation["confidence_band"] == "high"
    assert confirmation["suggested_status"] == "applied"
    assert confirmation["extracted"]["company"] == "Acme"
    assert confirmation["extracted"]["title"] == "Backend Intern"
    assert "acme.example/jobs/backend-intern" in confirmation["extracted"]["job_url"]

    assessment = classify_email(
        subject="Online assessment invitation",
        body="Your application for the Backend Intern position at Acme has been received. Please complete the online assessment scheduled on December 20, 2026.",
        sender="recruiting@acme.example",
    )
    assert assessment["classification"] == "assessment_invitation"
    assert assessment["suggested_status"] == "assessment"
    assert assessment["extracted"]["company"] == "Acme"
    assert assessment["extracted"]["assessment_date"] == "2026-12-20"

    interview = classify_email(
        subject="Interview invitation - Acme",
        body="We invite you for an interview for the Backend Intern role at Acme on December 22, 2026.",
        sender="recruiting@acme.example",
    )
    assert interview["classification"] == "interview_invitation"
    assert interview["suggested_status"] == "interview"
    assert interview["extracted"]["interview_date"] == "2026-12-22"

    rejection = classify_email(
        subject="Update on your Acme application",
        body="Thank you for your interest in the Backend Intern position at Acme. Unfortunately, we are not moving forward with other candidates at this time.",
        sender="careers@acme.example",
    )
    assert rejection["classification"] == "rejection"
    assert rejection["suggested_status"] == "rejected"

    offer = classify_email(
        subject="Offer letter",
        body="We are pleased to offer you the Backend Intern position at Acme. Your offer letter is attached.",
        sender="careers@acme.example",
    )
    assert offer["classification"] == "offer"
    assert offer["suggested_status"] == "offer"

    alert = classify_email(
        subject="10 new jobs for you - weekly job alert",
        body="New jobs matching your profile at Acme. Apply now! Unsubscribe from job alerts.",
        sender="alerts@jobs.example",
    )
    assert alert["classification"] == "job_alert"
    assert alert["confidence_band"] == "low"
    assert alert["application_related"] is False
    assert alert["suggested_status"] == ""

    newsletter = classify_email(
        subject="Career newsletter",
        body="This week's career tips and a special discount on our premium plan.",
        sender="news@career.example",
    )
    assert newsletter["classification"] in {"unrelated", "promotion", "job_alert"}
    assert newsletter["confidence_band"] == "low"
    assert newsletter["application_related"] is False


def test_sync_journey_duplicates_review_and_disconnect_preserve_records(monkeypatch):
    client = _new_client()
    account_id = _connect_account(client, monkeypatch, "gmail", "journey@example.test")

    payloads = [
        _payload(
            "p1",
            "Thank you for applying to Acme",
            "Thank you for applying to Acme for the Backend Intern position. Application date: 2026-12-15. View role: https://acme.example/jobs/backend-intern?utm_source=mail",
            received="2026-12-15T10:00:00Z",
            thread="thread-acme",
        ),
        _payload(
            "p2",
            "Online assessment invitation",
            "Your application for the Backend Intern position at Acme has been received. Please complete the online assessment scheduled on December 20, 2026.",
            received="2026-12-16T10:00:00Z",
            thread="thread-acme",
        ),
        _payload(
            "p3",
            "Interview invitation - Acme",
            "We invite you for an interview for the Backend Intern role at Acme on December 22, 2026.",
            received="2026-12-17T10:00:00Z",
            thread="thread-acme",
        ),
        _payload(
            "p4",
            "Offer letter",
            "We are pleased to offer you the Backend Intern position at Acme. Your offer letter is attached.",
            received="2026-12-18T10:00:00Z",
            thread="thread-acme",
        ),
        _payload(
            "p5",
            "Thank you for applying to Acme",
            "Thank you for applying to Acme for the Backend Intern position. Application date: 2026-12-15.",
            received="2026-12-18T11:00:00Z",
            thread="thread-acme",
        ),
        _payload(
            "p6",
            "10 new jobs for you - weekly job alert",
            "New jobs matching your profile at Acme. Apply now! Unsubscribe from job alerts.",
            sender="alerts@jobs.example",
            sender_name="Job Alerts",
            received="2026-12-18T12:00:00Z",
            thread="alert-thread",
        ),
        _payload(
            "p7",
            "Update on your application",
            "We are reviewing your application for the Data Intern position at Beta Labs. We will contact you soon.",
            sender="talent@betalabs.example",
            sender_name="Beta Labs Talent",
            received="2026-12-18T13:00:00Z",
            thread="thread-beta",
        ),
    ]
    _fake_fetch(monkeypatch, payloads)
    res = client.post(f"/api/emails/accounts/{account_id}/sync")
    assert res.status_code == 200, res.text
    result = res.json()
    run = result["run"]
    assert run["status"] == "completed"
    assert run["fetched"] == 7
    assert run["created_apps"] == 1
    assert run["review_items"] == 1
    assert run["ignored"] == 1
    assert result["needs_review_count"] == 1

    apps = client.get("/api/applications").json()
    acme = [a for a in apps if a["company"] == "Acme"]
    assert len(acme) == 1
    acme = acme[0]
    assert acme["status"] == "offer"  # older confirmation did not overwrite a more advanced stage
    assert acme["assessment_deadline"] == "2026-12-20"
    assert acme["interview_date"] == "2026-12-22"
    assert acme["applied_date"] == "2026-12-15"
    assert acme["origin"] == "email"
    assert acme["source"] == "Acme" or acme["source"] == "gmail"  # extracted sender domain rather than a platform
    assert not any(a["company"] == "Beta Labs" for a in apps)  # medium confidence waits for review

    detail = client.get(f"/api/applications/{acme['id']}").json()
    statuses = [event["new_status"] for event in detail["history"] if event["event_type"] in {"status_change", "email_created"}]
    assert "applied" in statuses and "assessment" in statuses and "interview" in statuses and "offer" in statuses
    assert statuses.index("applied") < statuses.index("assessment") < statuses.index("interview") < statuses.index("offer")
    assert len(detail["linked_emails"]) >= 5

    # Re-sync the same messages: no new application and no duplicate records.
    res_again = client.post(f"/api/emails/accounts/{account_id}/sync")
    assert res_again.status_code == 200
    assert res_again.json()["run"]["duplicates"] == 7
    assert len(client.get("/api/applications").json()) == len(apps)

    # Cross-account duplicate: same RFC Message-ID in a second connected mailbox.
    second_account = _connect_account(client, monkeypatch, "outlook", "second@example.test")
    _fake_fetch(monkeypatch, [payloads[0]])
    res_dup = client.post(f"/api/emails/accounts/{second_account}/sync")
    assert res_dup.status_code == 200
    assert res_dup.json()["run"]["duplicates"] == 1
    assert len(client.get("/api/applications").json()) == len(apps)
    with SessionLocal() as db:
        duplicate_row = db.query(EmailMessage).filter(EmailMessage.account_id == second_account).first()
        assert duplicate_row is not None
        assert duplicate_row.status == "duplicate"
        assert duplicate_row.duplicate_of_id is not None
        assert duplicate_row.application_id == acme["id"]

    # Review queue: accept creates an application, dismiss leaves none, reassign can correct a wrong match/classification.
    overview = client.get("/api/emails/overview").json()
    review = overview["review_queue"]
    assert len(review) == 1
    assert review[0]["extracted"]["company"] == "Beta Labs"
    accepted = client.post(
        f"/api/emails/messages/{review[0]['id']}/action",
        json={"action": "accept", "override_classification": "assessment_invitation", "override_status": "assessment"},
    )
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["status"] == "processed"
    beta_app_id = accepted.json()["application_id"]
    beta = client.get(f"/api/applications/{beta_app_id}").json()
    assert beta["status"] == "assessment"
    assert beta["company"] == "Beta Labs"

    _fake_fetch(
        monkeypatch,
        [
            _payload(
                "p8",
                "Update on your application",
                "We are reviewing your application for the Data Intern position at Beta Labs. We will contact you soon.",
                sender="talent@betalabs.example",
                received="2026-12-18T14:00:00Z",
                thread="thread-beta-2",
            )
        ],
    )
    p8_sync = client.post(f"/api/emails/accounts/{account_id}/sync")
    assert p8_sync.status_code == 200, p8_sync.text
    assert p8_sync.json()["run"]["status"] == "completed", p8_sync.text
    review2 = client.get("/api/emails/overview").json()["review_queue"]
    assert len(review2) == 1, p8_sync.text
    dismissed = client.post(f"/api/emails/messages/{review2[0]['id']}/action", json={"action": "dismiss"})
    assert dismissed.status_code == 200
    assert dismissed.json()["status"] == "ignored"

    # Disconnect revokes/clears tokens but preserves all applications and linked messages.
    disconnected = client.delete(f"/api/emails/accounts/{account_id}")
    assert disconnected.status_code == 200
    assert disconnected.json()["status"] == "disconnected"
    with SessionLocal() as db:
        acct = db.query(EmailAccount).filter(EmailAccount.id == account_id).first()
        assert acct.encrypted_access_token == ""
        assert acct.encrypted_refresh_token == ""
        assert db.query(EmailMessage).filter(EmailMessage.account_id == account_id).count() >= 7
    after = client.get("/api/applications").json()
    assert any(a["id"] == acme["id"] for a in after)
    assert any(a["id"] == beta_app_id for a in after)
    # Syncing a disconnected account is skipped and does not fetch.
    skipped = client.post(f"/api/emails/accounts/{account_id}/sync")
    assert skipped.status_code == 200
    assert skipped.json()["run"]["status"] == "skipped"


def test_email_accounts_and_messages_are_isolated_by_user(monkeypatch):
    owner = _new_client()
    other = _new_client()
    account_id = _connect_account(owner, monkeypatch, "gmail", "isolated@example.test")
    _fake_fetch(
        monkeypatch,
        [
            _payload(
                "iso1",
                "Thank you for applying to IsoCo",
                "Thank you for applying to IsoCo for the Software Intern position.",
                sender="careers@isoco.example",
            )
        ],
    )
    sync = owner.post(f"/api/emails/accounts/{account_id}/sync")
    assert sync.status_code == 200
    message_id = owner.get("/api/emails/messages").json()[0]["id"]
    app_id = owner.get("/api/applications").json()[0]["id"]

    assert other.get("/api/emails/overview").json()["accounts"] == []
    assert other.post(f"/api/emails/accounts/{account_id}/sync").status_code == 404
    assert other.delete(f"/api/emails/accounts/{account_id}").status_code == 404
    assert other.post(f"/api/emails/messages/{message_id}/action", json={"action": "dismiss"}).status_code == 404
    assert other.get(f"/api/applications/{app_id}").status_code == 404
    assert other.patch(f"/api/applications/{app_id}", json={"status": "rejected"}).status_code == 404
    assert other.delete(f"/api/applications/{app_id}").status_code == 404


def test_tracker_fields_history_stats_filters_and_followups(monkeypatch):
    client = _new_client()
    today = datetime.now(timezone.utc).date()
    overdue_date = (today - timedelta(days=2)).isoformat()
    upcoming_date = (today + timedelta(days=2)).isoformat()
    create = {
        "title": "Platform Intern",
        "company": "Gamma Systems",
        "location": "Remote",
        "url": "https://gamma.example/jobs/platform-intern",
        "status": "preparing",
        "source": "LinkedIn",
        "origin": "email",
        "employment_type": "Internship",
        "salary_text": "₹25,000/month",
        "resume_used": "resume_v2.pdf",
        "cover_letter": "Dear Gamma team...",
        "recruiter_name": "Dana Recruiter",
        "recruiter_email": "dana@gamma.example",
        "next_action": "Submit application",
        "follow_up_date": overdue_date,
        "notes": "Referred by senior",
    }
    created = client.post("/api/applications", json=create)
    assert created.status_code == 200, created.text
    app = created.json()
    for field in ("employment_type", "salary_text", "resume_used", "cover_letter", "recruiter_name", "recruiter_email", "next_action"):
        assert app[field] == create[field]
    detail = client.get(f"/api/applications/{app['id']}").json()
    assert detail["history"][0]["event_type"] == "created"

    second = client.post(
        "/api/applications",
        json={
            "title": "Data Intern",
            "company": "Delta Data",
            "status": "applied",
            "source": "Internshala",
            "follow_up_date": upcoming_date,
            "next_action": "Wait for response",
        },
    )
    assert second.status_code == 200
    second_app = second.json()
    assert second_app["applied_date"] == today.isoformat()

    stats = client.get("/api/applications/stats").json()
    assert stats["total"] == 2
    assert stats["preparing"] == 1
    assert stats["applied"] == 1
    assert stats["pending_responses"] == 1
    assert stats["overdue_follow_ups"] == 1
    assert stats["upcoming_follow_ups"] == 1
    assert stats["applied_this_week"] >= 1
    assert stats["applied_this_month"] >= 1
    assert stats["response_rate"] == 0.0

    patched = client.patch(
        f"/api/applications/{app['id']}",
        json={
            "status": "interview",
            "next_action": "Prepare system design",
            "interview_date": "2026-12-24T15:00:00Z",
            "follow_up_done": True,
            "source": "Wellfound",
            "job_description": "Platform engineering internship description.",
        },
    )
    assert patched.status_code == 200
    assert patched.json()["status"] == "interview"
    assert patched.json()["follow_up_done"] is True
    assert patched.json()["source"] == "Wellfound"
    assert patched.json()["job_description"] == "Platform engineering internship description."
    detail = client.get(f"/api/applications/{app['id']}").json()
    event_types = [e["event_type"] for e in detail["history"]]
    assert "status_change" in event_types
    assert "follow_up_completed" in event_types
    status_event = next(e for e in detail["history"] if e["event_type"] == "status_change")
    assert status_event["previous_status"] == "preparing"
    assert status_event["new_status"] == "interview"
    assert status_event["source"] == "manual"

    stats2 = client.get("/api/applications/stats").json()
    assert stats2["interviews"] == 1
    assert stats2["overdue_follow_ups"] == 0
    assert stats2["interview_conversion_rate"] > 0

    # Manual updates may move an application to any supported stage and are recorded in history.
    regressed = client.patch(f"/api/applications/{app['id']}", json={"status": "shortlisted"})
    assert regressed.status_code == 200
    assert regressed.json()["status"] == "shortlisted"

    # Server-side filters.
    by_company = client.get("/api/applications", params={"company": "Gamma Systems"}).json()
    assert len(by_company) == 1 and by_company[0]["id"] == app["id"]
    by_source = client.get("/api/applications", params={"source": "Internshala"}).json()
    assert len(by_source) == 1 and by_source[0]["id"] == second_app["id"]
    assert len(client.get("/api/applications", params={"q": "Dana"}).json()) == 1
    assert len(client.get("/api/applications", params={"limit": 1}).json()) == 1
    assert len(client.get("/api/applications", params={"date_from": upcoming_date}).json()) == 0

    history = client.get(f"/api/applications/{app['id']}/history").json()
    assert len(history) >= 4

    # Delete removes events and keeps other records intact.
    deleted = client.delete(f"/api/applications/{app['id']}")
    assert deleted.status_code == 200
    with SessionLocal() as db:
        assert db.query(ApplicationEvent).filter(ApplicationEvent.application_id == app["id"]).count() == 0
    assert client.get(f"/api/applications/{second_app['id']}").status_code == 200


def test_csv_import_preview_validation_duplicates_and_commit():
    client = _new_client()
    existing = client.post(
        "/api/applications",
        json={
            "title": "Existing Intern",
            "company": "Existing Co",
            "url": "https://existing.example/job",
            "status": "applied",
            "notes": "Keep my notes",
        },
    ).json()
    csv_text = "\n".join(
        [
            "title,company,location,url,status,source,applied_date,follow_up_date,next_action,recruiter_email",
            "New Intern,New Co,Remote,https://new.example/job,Application Received,LinkedIn,2026-12-16,2026-12-20,Send follow-up,recruiter@new.example",
            "Duplicate Intern,New Co,Remote,https://new.example/job?utm_source=csv,Applied,LinkedIn,2026-12-16,,,",
            "Existing Intern,Existing Co,,https://existing.example/job?utm_source=csv,Applied,Manual,2026-12-10,,,",
            "Bad Row,Bad Co,,,,Bogus,2026-13-40,,,",
        ]
    ).encode("utf-8")
    preview = client.post(
        "/api/applications/import",
        files={"file": ("applications.csv", csv_text, "text/csv")},
        params={"dry_run": "true"},
    )
    assert preview.status_code == 200, preview.text
    body = preview.json()
    assert body["dry_run"] is True
    assert body["total_rows"] == 4
    assert body["valid_rows"] == 1
    assert body["created"] == 0
    assert body["skipped_duplicates"] == 2
    assert body["error_rows"] == 1
    assert any(r["action"] == "skip_duplicate" and r["duplicate_existing"] for r in body["rows"])
    assert client.get("/api/applications", params={"q": "New Intern"}).json() == []

    committed = client.post(
        "/api/applications/import",
        files={"file": ("applications.csv", csv_text, "text/csv")},
        params={"dry_run": "false"},
    )
    assert committed.status_code == 200, committed.text
    committed_body = committed.json()
    assert committed_body["created"] == 1
    assert committed_body["skipped_duplicates"] == 2
    imported = client.get("/api/applications", params={"q": "New Intern"}).json()
    assert len(imported) == 1
    app = imported[0]
    assert app["status"] == "application_received"
    assert app["source"] == "LinkedIn"
    assert app["origin"] == "csv"
    assert app["next_action"] == "Send follow-up"
    assert app["recruiter_email"] == "recruiter@new.example"
    detail = client.get(f"/api/applications/{app['id']}").json()
    assert any(e["event_type"] == "imported" for e in detail["history"])

    existing_after = client.get(f"/api/applications/{existing['id']}").json()
    assert existing_after["notes"] == "Keep my notes"

    # Second commit skips the already-created imported record.
    again = client.post(
        "/api/applications/import",
        files={"file": ("applications.csv", csv_text, "text/csv")},
        params={"dry_run": "false"},
    ).json()
    assert again["created"] == 0
    assert again["skipped_duplicates"] == 3

    bad = client.post(
        "/api/applications/import",
        files={"file": ("bad.csv", b"title,company\n", "text/csv")},
    )
    assert bad.status_code == 400
    oversized = client.post(
        "/api/applications/import",
        files={"file": ("big.csv", b"title\n" + b"x" * 1_100_000, "text/csv")},
    )
    assert oversized.status_code == 400


def test_provider_message_parsing_and_rate_limit_handling():
    account = SimpleNamespace(provider="gmail", sync_cursor="", sync_cursor_type="")

    def gmail_handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.endswith("/profile"):
            return httpx.Response(200, json={"historyId": "900", "emailAddress": "user@gmail.example"})
        if path.endswith("/messages"):
            return httpx.Response(200, json={"messages": [{"id": "m1"}]})
        if path.endswith("/messages/m1"):
            body_data = base64.urlsafe_b64encode(b"Thank you for applying to Acme for the Backend Intern position.").decode().rstrip("=")
            return httpx.Response(
                200,
                json={
                    "id": "m1",
                    "threadId": "t1",
                    "internalDate": "1765792800000",
                    "snippet": "Thank you for applying",
                    "payload": {
                        "mimeType": "text/plain",
                        "headers": [
                            {"name": "From", "value": "Acme Careers <careers@acme.example>"},
                            {"name": "Subject", "value": "Thank you for applying to Acme"},
                            {"name": "Message-ID", "value": "<m1@acme.example>"},
                        ],
                        "body": {"data": body_data},
                    },
                },
            )
        return httpx.Response(404, json={})

    async def run_gmail():
        transport = httpx.MockTransport(gmail_handler)
        async with httpx.AsyncClient(transport=transport) as http:
            return await email_service.fetch_gmail_messages(account, "token", 10, client=http)

    payloads, cursor_type, cursor = asyncio.run(run_gmail())
    assert cursor_type == "gmail_history"
    assert cursor == "900"
    assert len(payloads) == 1
    assert payloads[0]["sender"] == "careers@acme.example"
    assert payloads[0]["sender_name"] == "Acme Careers"
    assert "Thank you for applying" in payloads[0]["body_text"]

    def rate_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, headers={"Retry-After": "60"})

    async def run_rate():
        transport = httpx.MockTransport(rate_handler)
        async with httpx.AsyncClient(transport=transport) as http:
            try:
                await email_service.fetch_gmail_messages(account, "token", 10, client=http)
            except email_service.EmailRateLimitError as exc:
                return exc.retry_after
        return None

    assert asyncio.run(run_rate()) == 60

    outlook_account = SimpleNamespace(provider="outlook", sync_cursor="", sync_cursor_type="")

    def outlook_handler(request: httpx.Request) -> httpx.Response:
        assert "delta" in str(request.url)
        return httpx.Response(
            200,
            json={
                "value": [
                    {
                        "id": "o1",
                        "internetMessageId": "<o1@acme.example>",
                        "conversationId": "c1",
                        "from": {"emailAddress": {"name": "Acme Recruiting", "address": "recruiting@acme.example"}},
                        "subject": "Interview invitation",
                        "receivedDateTime": "2026-12-17T09:00:00Z",
                        "bodyPreview": "Interview invitation for Backend Intern at Acme",
                        "body": {"contentType": "html", "content": "<p>We invite you for an interview for the Backend Intern role at Acme.</p>"},
                    }
                ],
                "@odata.deltaLink": "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?token=next",
            },
        )

    async def run_outlook():
        transport = httpx.MockTransport(outlook_handler)
        async with httpx.AsyncClient(transport=transport) as http:
            return await email_service.fetch_outlook_messages(outlook_account, "token", 10, client=http)

    outlook_payloads, cursor_type, cursor = asyncio.run(run_outlook())
    assert cursor_type == "outlook_delta"
    assert "delta?token=next" in cursor
    assert len(outlook_payloads) == 1
    assert outlook_payloads[0]["sender"] == "recruiting@acme.example"
    assert "We invite you for an interview" in outlook_payloads[0]["body_text"]


def test_refresh_token_and_scheduled_email_sync(monkeypatch):
    client = _new_client()
    account_id = _connect_account(client, monkeypatch, "gmail", "scheduler@example.test")
    settings = _patch_oauth(monkeypatch, _TEST_OAUTH_SETTINGS)

    class FakeResponse:
        status_code = 200
        is_success = True

        def json(self):
            return {"access_token": "refreshed-access-secret", "expires_in": 3600}

    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def post(self, *args, **kwargs):
            return FakeResponse()

    with SessionLocal() as db:
        account = db.query(EmailAccount).filter(EmailAccount.id == account_id).first()
        account.token_expires_at = datetime.now(timezone.utc) - timedelta(minutes=5)
        db.add(account)
        db.commit()
        monkeypatch.setattr(email_service.httpx, "AsyncClient", FakeAsyncClient)
        new_token = asyncio.run(email_service.refresh_access_token(db, account))
        assert new_token == "refreshed-access-secret"
        db.refresh(account)
        assert "refreshed-access-secret" not in account.encrypted_access_token
        assert token_crypto.decrypt_secret(account.encrypted_access_token) == "refreshed-access-secret"

        # Force the account back to connected/valid for the scheduled sync test.
        account.token_expires_at = datetime.now(timezone.utc) + timedelta(hours=1)
        db.add(account)
        db.commit()

    enabled = client.put("/api/emails/settings", json={"enabled": True, "frequency": "every_6h"})
    assert enabled.status_code == 200
    assert enabled.json()["email_sync_enabled"] is True

    _fake_fetch(
        monkeypatch,
        [
            _payload(
                "sched1",
                "Thank you for applying to ScheduleCo",
                "Thank you for applying to ScheduleCo for the Cloud Intern position.",
                sender="careers@scheduleco.example",
                received="2026-12-18T15:00:00Z",
            )
        ],
    )
    monkeypatch.setattr(
        "app.auth.get_settings",
        lambda: SimpleNamespace(automation_secret="scheduler-secret-123", app_access_user="", app_access_password=""),
    )
    anon = CSRFTestClient(app)
    assert anon.post("/api/emails/sync-scheduled").status_code == 401
    assert anon.post("/api/emails/sync-scheduled", headers={"X-Automation-Secret": "wrong"}).status_code == 401
    scheduled = anon.post("/api/emails/sync-scheduled", headers={"X-Automation-Secret": "scheduler-secret-123"})
    assert scheduled.status_code == 200, scheduled.text
    body = scheduled.json()
    assert body["kind"] == "scheduled"
    assert body["count"] == 1
    assert body["runs"][0]["kind"] == "scheduled"
    assert body["runs"][0]["status"] == "completed"
    assert body["runs"][0]["created_apps"] == 1
    assert any(a["company"] == "ScheduleCo" for a in client.get("/api/applications").json())

    # Within the frequency window, another scheduled call is not due.
    again = anon.post("/api/emails/sync-scheduled", headers={"X-Automation-Secret": "scheduler-secret-123"})
    assert again.status_code == 200
    assert again.json()["count"] == 0

    # Disable email automation and age the last sync: it must remain skipped.
    disabled = client.put("/api/emails/settings", json={"enabled": False, "frequency": "every_6h"})
    assert disabled.status_code == 200
    with SessionLocal() as db:
        account = db.query(EmailAccount).filter(EmailAccount.id == account_id).first()
        account.last_sync_at = datetime.now(timezone.utc) - timedelta(days=2)
        db.add(account)
        db.commit()
    skipped = anon.post("/api/emails/sync-scheduled", headers={"X-Automation-Secret": "scheduler-secret-123"})
    assert skipped.status_code == 200
    assert skipped.json()["count"] == 0


def test_sync_failure_does_not_advance_email_cursor(monkeypatch):
    client = _new_client()
    address = f"cursor-{uuid.uuid4().hex[:8]}@example.test"
    account_id = _connect_account(client, monkeypatch, "gmail", address)
    _patch_oauth(monkeypatch, _TEST_OAUTH_SETTINGS)

    async def fake_refresh(db, account, force=False):
        return "access-token"

    good = _payload(
        "cursor-good",
        "Application update",
        "Thanks for applying to CursorCo for the Software Intern position.",
        sender="careers@cursorco.example",
        received="2026-12-18T10:00:00Z",
    )
    bad = _payload(
        "cursor-bad",
        "Interview invitation",
        "Interview invitation for Software Intern at CursorCo.",
        sender="careers@cursorco.example",
        received="2026-12-18T11:00:00Z",
    )
    state = {"fail": True}

    async def fake_fetch(account, token, max_messages=None):
        return [good, bad], "gmail_history", "999"

    def flaky_process(db, user_id, account, payload):
        if payload["provider_message_id"] == "cursor-bad" and state["fail"]:
            raise RuntimeError("simulated processing failure")
        return {"action": "ignored", "email_message": None, "application": None}

    monkeypatch.setattr(email_service, "refresh_access_token", fake_refresh)
    monkeypatch.setattr(email_service, "_fetch_with_retries", fake_fetch)
    monkeypatch.setattr(email_service, "process_email_payload", flaky_process)

    first = client.post(f"/api/emails/accounts/{account_id}/sync")
    assert first.status_code == 200, first.text
    assert first.json()["run"]["failed"] == 1
    with SessionLocal() as db:
        account = db.query(EmailAccount).filter(EmailAccount.id == account_id).first()
        assert account.sync_cursor == ""

    state["fail"] = False
    second = client.post(f"/api/emails/accounts/{account_id}/sync")
    assert second.status_code == 200, second.text
    assert second.json()["run"]["failed"] == 0
    with SessionLocal() as db:
        account = db.query(EmailAccount).filter(EmailAccount.id == account_id).first()
        assert account.sync_cursor == "999"
        assert account.sync_cursor_type == "gmail_history"
