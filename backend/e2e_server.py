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

from app.main import app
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
