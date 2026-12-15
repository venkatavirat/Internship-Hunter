from fastapi import APIRouter

from ..config import get_settings
from ..models.schemas import HealthResponse

router = APIRouter()


@router.get("/health", response_model=HealthResponse)
def health() -> HealthResponse:
    settings = get_settings()
    has_gemini = bool(getattr(settings, "gemini_api_key", ""))
    has_nvidia = bool(getattr(settings, "nvidia_api_key", ""))
    litellm_enabled = bool(getattr(settings, "litellm_enabled", False))
    configured = has_gemini or has_nvidia or litellm_enabled

    if configured:
        if settings.ai_provider_mode == "litellm" and litellm_enabled:
            ai_mode = "litellm_proxy"
        elif settings.ai_provider_mode == "nvidia" and has_nvidia:
            ai_mode = "nvidia_direct"
        elif has_gemini:
            ai_mode = "gemini_direct"
        elif has_nvidia:
            ai_mode = "nvidia_direct"
        else:
            ai_mode = "litellm_proxy"
    else:
        ai_mode = "none"

    return HealthResponse(
        status="ok",
        app=settings.app_name,
        env=settings.app_env,
        ai_configured=configured,
        ai_mode=ai_mode,
        ai_provider_mode=settings.ai_provider_mode,
        litellm_enabled=litellm_enabled,
    )
