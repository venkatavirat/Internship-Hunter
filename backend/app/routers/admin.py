from fastapi import APIRouter, Depends

from ..auth import get_current_admin
from ..models.auth_schemas import AuthResponse, UserOut
from ..models.db_models import User

router = APIRouter()


@router.get("/admin/session", response_model=AuthResponse)
def admin_session(current_admin: User = Depends(get_current_admin)) -> AuthResponse:
    return AuthResponse(user=UserOut(id=current_admin.id, email=current_admin.email, role="admin", is_active=bool(current_admin.is_active), created_at=current_admin.created_at, last_login_at=current_admin.last_login_at))
