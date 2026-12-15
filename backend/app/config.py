from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict


# Resolve repo root so .env is found regardless of cwd.
REPO_ROOT = Path(__file__).resolve().parents[2]
ENV_FILE = REPO_ROOT / ".env"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(ENV_FILE),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_name: str = "AI Internship Hunter"
    app_env: str = "development"
    database_url: str = f"sqlite:///{(REPO_ROOT / 'data' / 'internship_hunter.db').as_posix()}"
    # Marketplace Postgres integrations provide a pooled URL under this name.
    # Prefer it when DATABASE_URL was not explicitly set.
    postgres_url: str = ""
    # Create tables on startup. Keep enabled for local SQLite and a fresh Postgres
    # database. Disable only after schema migrations are managed separately.
    db_auto_create: bool = True

    # Optional single-user Basic auth. Leave blank for local development;
    # set both values for any public deployment.
    app_access_user: str = ""
    app_access_password: str = ""
    # Optional secret for scheduled automation calls (e.g. GitHub Actions).
    automation_secret: str = ""

    # AI provider selection. Gemini direct is the verified free path.
    # NVIDIA direct is an additional/fallback provider. LiteLLM remains optional.
    ai_provider_mode: Literal["gemini", "nvidia", "litellm", "auto"] = "gemini"
    gemini_model: str = "gemini-3.5-flash-lite"
    gemini_fallback_models: str = "gemini-3.1-flash-lite-preview,gemini-3.1-flash-lite"
    nvidia_model: str = "meta/llama-3.1-8b-instruct"
    nvidia_fallback_models: str = "mistralai/mistral-7b-instruct-v0.3"
    nvidia_base_url: str = "https://integrate.api.nvidia.com/v1"
    ai_timeout_seconds: float = 20.0
    ai_max_retries: int = 2
    ai_retry_delay_seconds: float = 1.0
    # Overall request budget keeps retries and model fallbacks inside serverless
    # function duration limits. Requests degrade to a safe 503 when exhausted.
    ai_total_budget_seconds: float = 25.0

    # LiteLLM proxy (optional). The app talks to the proxy via an OpenAI-compatible API.
    litellm_enabled: bool = False
    litellm_base_url: str = "http://127.0.0.1:4000"
    litellm_model: str = "internship-hunter"
    litellm_master_key: str = ""

    # Direct provider keys. Read from env only; never exposed to frontend/logs.
    gemini_api_key: str = ""
    nvidia_api_key: str = ""

    # CORS for local frontend dev and configured production origins.
    frontend_origin: str = "http://localhost:5173"
    frontend_origins: str = "http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000"


@lru_cache
def get_settings() -> Settings:
    return Settings()
