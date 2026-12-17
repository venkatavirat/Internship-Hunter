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

    # Read-only email integrations (Gmail API + Microsoft Graph OAuth).
    # Leave client credentials blank to keep providers disconnected.
    gmail_client_id: str = ""
    gmail_client_secret: str = ""
    outlook_client_id: str = ""
    outlook_client_secret: str = ""
    outlook_tenant: str = "common"
    oauth_redirect_base: str = ""
    email_token_encryption_key: str = ""
    email_sync_max_messages: int = 50
    email_sync_enabled_default: bool = False

    # AI provider selection. `ai_provider_mode` is retained for compatibility;
    # task routing now decides the actual provider/model order.
    ai_provider_mode: Literal["gemini", "nvidia", "litellm", "auto"] = "auto"

    # Hard free-only policy. No env override is provided for the paid ceiling.
    ai_paid_usage_ceiling_inr: float = 0.0
    ai_daily_request_limit: int = 200
    ai_provider_daily_request_limit: int = 100
    ai_openrouter_daily_request_limit: int = 50
    ai_daily_token_limit: int = 2_000_000
    ai_cache_enabled: bool = True
    ai_cache_ttl_seconds: int = 3600
    ai_circuit_failure_threshold: int = 3
    ai_circuit_cooldown_seconds: int = 300
    ai_prompt_version: str = "2026-12-15-v1"
    ai_temperature: float = 0.2
    ai_openrouter_catalog_ttl_seconds: int = 3600
    # JSON mapping of task name -> list of "provider:model" candidates. Invalid
    # candidates are rejected by the free-model allowlist before any request.
    ai_task_routes_json: str = ""

    # Google Gemini direct (verified free flash-lite models only).
    gemini_model: str = "gemini-3.5-flash-lite"
    gemini_fallback_models: str = "gemini-3.1-flash-lite-preview,gemini-3.1-flash-lite"
    gemini_free_models: str = "gemini-3.5-flash-lite,gemini-3.1-flash-lite-preview,gemini-3.1-flash-lite"
    gemini_timeout_seconds: float = 20.0

    # OpenRouter (OpenAI-compatible, strict :free/zero-price allowlist).
    openrouter_api_key: str = ""
    openrouter_base_url: str = "https://openrouter.ai/api/v1"
    openrouter_enabled: bool = False
    openrouter_model: str = ""
    openrouter_free_models: str = (
        "meta/muse-ember-1.1:free,nvidia/nemotron-3.5-super-vl:free,"
        "liquid/lfm-3-1.7b:free,z-ai/glm-5.3:free"
    )
    openrouter_timeout_seconds: float = 20.0

    # NVIDIA NIM. Disabled by default: the configured key was rejected in live
    # tests and hosted NIM free access is for prototyping, not production.
    nvidia_model: str = "meta/llama-3.1-8b-instruct"
    nvidia_fallback_models: str = "meta/llama-3.3-70b-instruct,mistralai/mistral-nemotron"
    nvidia_base_url: str = "https://integrate.api.nvidia.com/v1"
    nvidia_enabled: bool = False
    nvidia_free_tier_confirmed: bool = False
    nvidia_free_models: str = (
        "meta/llama-3.1-8b-instruct,meta/llama-3.3-70b-instruct,mistralai/mistral-nemotron"
    )
    nvidia_timeout_seconds: float = 15.0

    # Ollama local OpenAI-compatible API. Never used in cloud by default.
    ollama_enabled: bool = False
    ollama_base_url: str = "http://127.0.0.1:11434"
    ollama_model: str = ""
    ollama_free_models: str = ""
    ollama_timeout_seconds: float = 30.0

    # Shared retry/budget controls.
    ai_timeout_seconds: float = 20.0
    ai_max_retries: int = 2
    ai_retry_delay_seconds: float = 1.0
    # Overall request budget keeps retries and model fallbacks inside serverless
    # function duration limits. Requests degrade to a safe 503 when exhausted.
    ai_total_budget_seconds: float = 25.0

    # Optional LiteLLM proxy. It is eligible only for models explicitly listed in
    # LITELLM_FREE_MODELS and verified by the free-policy allowlist.
    litellm_enabled: bool = False
    litellm_base_url: str = "http://127.0.0.1:4000"
    litellm_model: str = "internship-hunter"
    litellm_master_key: str = ""
    litellm_free_models: str = ""
    litellm_timeout_seconds: float = 20.0

    # Direct provider keys. Read from env only; never exposed to frontend/logs.
    gemini_api_key: str = ""

    # CORS for local frontend dev and configured production origins.
    frontend_origin: str = "http://localhost:5173"
    frontend_origins: str = "http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000"

    # Auth/session settings. Keep local-dev seeding and demo login disabled by default in code;
    # enable explicitly in local development .env only (never in production).
    session_cookie_name: str = "ih_session"
    session_ttl_days: int = 14
    session_cookie_secure: bool = False
    session_cookie_samesite: Literal["lax", "strict", "none"] = "lax"
    auth_seed_local_dev: bool = False
    auth_demo_enabled: bool = False
    auth_demo_email: str = "demo@internshiphunter.local"
    auth_demo_password: str = ""
    auth_dev_admin_email: str = "admin@internshiphunter.local"
    auth_dev_user_email: str = "user@internshiphunter.local"
    auth_dev_seed_file: str = str(REPO_ROOT / "data" / "dev_seed_credentials.txt")


@lru_cache
def get_settings() -> Settings:
    return Settings()
