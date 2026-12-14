from fastapi import APIRouter

from ..config import get_settings
from ..models.schemas import HealthResponse

router = APIRouter()


@router.get("/health", response_model=HealthResponse)
def health() -> HealthResponse:
    settings = get_settings()
    has_gemini = bool(settings.gemini_api_key)
    litellm_enabled = bool(settings.litellm_enabled)
    configured = has_gemini or litellm_enabled

    if configured:
        if settings.ai_provider_mode == "litellm" and litellm_enabled:
            ai_mode = "litellm_proxy"
        elif has_gemini:
            ai_mode = "gemini_direct"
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
