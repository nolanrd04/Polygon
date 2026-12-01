from fastapi import APIRouter, Depends
from app.core.security import get_current_user
from app.models.user import User, UserResponse

router = APIRouter()


@router.get("/me", response_model=UserResponse)
async def get_current_user_profile(current_user: User = Depends(get_current_user)):
    return UserResponse(
        id=current_user.id,
        username=current_user.username,
        created_at=current_user.created_at,
        updated_at=current_user.updated_at
    )
