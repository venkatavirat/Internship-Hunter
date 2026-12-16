from fastapi import APIRouter

from ..models.schemas import AIStatusOut
from ..services.ai_service import get_ai_status

router = APIRouter()


@router.get("/ai/status", response_model=AIStatusOut)
def ai_status() -> AIStatusOut:
    """Backend support for the provider health/usage dashboard.

    This endpoint never returns secrets or provider API keys. A provider is
    reported as available only after a successful request, never from key
    presence alone.
    """
    return AIStatusOut(**get_ai_status())
