import os
import tempfile
from pathlib import Path

from fastapi.responses import Response

_database_path = Path(tempfile.gettempdir()) / f"internship-hunter-e2e-{os.getpid()}.sqlite3"
os.environ.update(
    {
        "APP_ENV": "test",
        "DATABASE_URL": f"sqlite:///{_database_path.as_posix()}",
        "DB_AUTO_CREATE": "true",
        "AUTH_DEMO_ENABLED": "true",
        "AUTH_DEMO_EMAIL": "e2e@internshiphunter.test",
        "AUTH_DEMO_PASSWORD": "e2e-local-password",
        "AUTH_DEV_SEED_FILE": str(Path(tempfile.gettempdir()) / f"internship-hunter-e2e-seed-{os.getpid()}.txt"),
        "APP_ACCESS_USER": "",
        "APP_ACCESS_PASSWORD": "",
        "APP_AUTH_USER": "",
        "APP_AUTH_PASSWORD": "",
        "AUTOMATION_SECRET": "",
        "AI_PROVIDER_MODE": "auto",
        "AI_TASK_ROUTES_JSON": "",
        "GEMINI_API_KEY": "",
        "OPENROUTER_API_KEY": "",
        "OPENROUTER_ENABLED": "false",
        "OPENROUTER_MODEL": "",
        "NVIDIA_ENABLED": "false",
        "NVIDIA_API_KEY": "",
        "LITELLM_ENABLED": "false",
        "LITELLM_MASTER_KEY": "",
        "OLLAMA_ENABLED": "false",
        "OLLAMA_MODEL": "",
    }
)

from app.db import SessionLocal
from app.main import app
from app.models.db_models import EmailAccount, EmailMessage, EmailSyncRun, User, utcnow
from app.services.docx_service import build_resume_docx
from app.services.pdf_service import build_resume_pdf

_fixture = {
    "name": "Jamie Example",
    "email": "jamie@example.test",
    "phone": "+1 555 0100",
    "location": "Remote",
    "sections": [
        ("Skills", "Python, SQL"),
        ("Projects", "Built a Python API for a course project."),
        ("Education", "BSc Computer Science"),
    ],
}


@app.get("/api/e2e/fixtures/resume.pdf")
def resume_pdf_fixture():
    return Response(
        content=build_resume_pdf(**_fixture),
        media_type="application/pdf",
    )


@app.get("/api/e2e/fixtures/resume.docx")
def resume_docx_fixture():
    return Response(
        content=build_resume_docx(**_fixture),
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    )


@app.post("/api/e2e/fixtures/email-review")
def seed_email_review_fixture():
    """Create synthetic review-queue messages for the local Playwright test database only."""
    db = SessionLocal()
    try:
        user = db.query(User).filter(User.email == "e2e@internshiphunter.test").first()
        if not user:
            return Response(content='{"detail":"Demo user not created yet."}', status_code=409, media_type="application/json")
        account = EmailAccount(
            user_id=user.id,
            provider="gmail",
            email_address="candidate.e2e@example.test",
            status="connected",
            scopes="https://www.googleapis.com/auth/gmail.readonly",
            last_sync_at=utcnow(),
        )
        db.add(account)
        db.flush()
        rows = [
            {
                "provider_message_id": "e2e-review-1",
                "subject": "Application received - Backend Intern at Acme Corp",
                "sender": "recruiting@acme.example",
                "snippet": "We have received your application for the Backend Intern role.",
                "classification": "application_received",
                "confidence": 0.62,
                "reason": "Medium confidence: acknowledgement wording.",
                "extracted": '{"company":"Acme Corp","title":"Backend Intern","platform":"LinkedIn","job_url":"https://acme.example/jobs/backend-intern"}',
            },
            {
                "provider_message_id": "e2e-review-2",
                "subject": "Interview invitation - Data Intern at Beta Labs",
                "sender": "talent@beta.example",
                "snippet": "Please share your availability for an interview.",
                "classification": "interview_invitation",
                "confidence": 0.64,
                "reason": "Medium confidence: interview request.",
                "extracted": '{"company":"Beta Labs","title":"Data Intern","platform":"Company portal"}',
            },
        ]
        for row in rows:
            db.add(EmailMessage(
                user_id=user.id,
                account_id=account.id,
                provider="gmail",
                provider_message_id=row["provider_message_id"],
                internet_message_id=f"<{row['provider_message_id']}@e2e.test>",
                thread_id="e2e-thread",
                dedupe_hash=f"hash-{row['provider_message_id']}",
                sender=row["sender"],
                sender_name="Recruiting Team",
                subject=row["subject"],
                received_at=utcnow(),
                snippet=row["snippet"],
                body_text=row["snippet"],
                platform="",
                classification=row["classification"],
                confidence=row["confidence"],
                confidence_band="medium",
                status="needs_review",
                reason=row["reason"],
                extracted_json=row["extracted"],
            ))
        db.add(EmailSyncRun(
            user_id=user.id,
            account_id=account.id,
            kind="manual",
            status="completed",
            fetched=2,
            processed=0,
            review_items=2,
            message="Synthetic QA sync run.",
            finished_at=utcnow(),
        ))
        db.commit()
        return {"seeded": True, "account_id": account.id, "review_items": len(rows)}
    finally:
        db.close()
