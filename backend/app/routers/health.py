import logging

from fastapi import APIRouter

from ..config import get_settings
from ..models.schemas import HealthResponse
from ..services.ai_service import get_ai_status

logger = logging.getLogger(__name__)

router = APIRouter()

_MODE_LABELS = {
    "gemini": "gemini_direct",
    "openrouter": "openrouter_free",
    "nvidia": "nvidia_direct",
    "ollama": "ollama_local",
    "litellm": "litellm_proxy",
}


@router.get("/health", response_model=HealthResponse)
def health() -> HealthResponse:
    settings = get_settings()
    try:
        ai = get_ai_status()
    except Exception as exc:
        # Health must not fail because the optional status tables are unavailable.
        logger.warning("AI status unavailable for health (%s)", type(exc).__name__)
        ai = {"providers": {}, "primary_provider": "none"}

    providers = ai.get("providers", {}) or {}
    available = [name for name, item in providers.items() if item.get("available")]
    configured = [name for name, item in providers.items() if item.get("configured")]
    primary = ai.get("primary_provider") or ""
    if primary == "none":
        primary = ""
    if not primary and available:
        primary = available[0]
    if not primary and configured:
        primary = configured[0]

    if available:
        ai_mode = _MODE_LABELS.get(primary, f"{primary}_verified")
        ai_status = "verified"
        ai_verified = True
    elif configured:
        ai_mode = f"{primary}_unverified"
        ai_status = "unverified"
        ai_verified = False
    else:
        ai_mode = "none"
        ai_status = "none"
        ai_verified = False

    return HealthResponse(
        status="ok",
        app=settings.app_name,
        env=settings.app_env,
        ai_configured=bool(configured),
        ai_mode=ai_mode,
        ai_provider_mode=getattr(settings, "ai_provider_mode", "auto"),
        litellm_enabled=bool(getattr(settings, "litellm_enabled", False)),
        ai_status=ai_status,
        ai_verified=ai_verified,
        primary_provider=primary or "none",
    )
