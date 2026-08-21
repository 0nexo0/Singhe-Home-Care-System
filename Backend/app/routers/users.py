# backend/app/routers/users.py
from fastapi import APIRouter, Depends, HTTPException, status, Query, Request
from sqlalchemy.orm import Session
from typing import List, Optional
from datetime import datetime
import json
import re

from app.database import get_db, User, UserSession, RefreshToken, UserRole
from app.schemas import UserResponse, UserCreate, UserUpdate, UserResetPassword, MessageResponse
from app.auth import role_required
from app.utils.security import get_password_hash, verify_password
from app.utils.audit_logger import AuditLogger, AuditActions
from app.utils.password_policy import check_password
from app.utils.cache import TokenCache

router = APIRouter(prefix="/api/users", tags=["User Management"])


# ==================== VALIDATION HELPERS ====================

def validate_epf(epf_no: str) -> bool:
    """
    Validate EPF number - only digits, 1-5 characters
    Returns True if valid, False otherwise
    """
    return bool(re.match(r'^\d{1,5}$', epf_no))


def validate_name(name: str) -> bool:
    """
    Validate name - letters, spaces, hyphens only
    Returns True if valid, False otherwise
    """
    return bool(re.match(r'^[A-Za-z\s\-]+$', name))


# Password rules live in app/utils/password_policy.py so the API, the
# Pydantic schemas and this router cannot drift apart (they had already:
# this copy allowed 8 characters while enforcing nothing about case,
# repetition, or the user's own name appearing in the password).


def revoke_all_user_access(db: Session, user_id: int):
    """
    Revoke every credential a user currently holds: DB sessions AND all
    outstanding refresh-token families.

    Revoking sessions alone was not enough. A refresh token lives in an
    httpOnly cookie for REFRESH_TOKEN_EXPIRE_DAYS and is validated against
    the token cache / refresh_tokens table, not against user_sessions --
    so after an admin reset someone's password or deactivated them, the
    holder of a still-valid refresh cookie could keep minting fresh access
    tokens. /auth/change-password already did this; the admin-side
    endpoints did not.
    """
    db.query(UserSession).filter(
        UserSession.user_id == user_id,
        UserSession.is_revoked == False
    ).update({"is_revoked": True})

    families = [
        r.family_id for r in db.query(RefreshToken.family_id).filter(
            RefreshToken.user_id == user_id,
            RefreshToken.is_revoked == False,
        ).distinct()
    ]
    for family_id in families:
        TokenCache.revoke_family(family_id, 60 * 60 * 24 * 30)

    if families:
        db.query(RefreshToken).filter(
            RefreshToken.user_id == user_id,
            RefreshToken.is_revoked == False,
        ).update({"is_revoked": True})

    db.commit()
    return len(families)


# ==================== GET ENDPOINTS ====================

@router.get("/", response_model=List[UserResponse])
async def get_all_users(
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=1000),
    search: Optional[str] = None,
    role: Optional[str] = None,
    is_active: Optional[bool] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(role_required(["admin"]))
):
    """Get all users with filters (Admin only)"""
    query = db.query(User)

    if search:
        query = query.filter(
            (User.username.contains(search)) |
            (User.first_name.contains(search)) |
            (User.last_name.contains(search)) |
            (User.epf_no.contains(search))
        )

    if role:
        # The role column is Enum(UserRole), which SQLAlchemy persists as
        # the member NAME ('AGENT'), while the API speaks in values
        # ('agent'). Passing the raw string through only matched because
        # MySQL's utf8mb4_general_ci collation is case-insensitive -- on a
        # case-sensitive collation (or SQLite/Postgres) this filter
        # returns nothing at all. Map the value onto the enum member, and
        # 400 on an unknown role instead of forwarding it to the query.
        try:
            query = query.filter(User.role == UserRole(role))
        except ValueError:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Unknown role '{role}'",
            )

    if is_active is not None:
        query = query.filter(User.is_active == is_active)

    query = query.order_by(User.created_at.desc())
    users = query.offset(skip).limit(limit).all()

    return users


@router.get("/{user_id}", response_model=UserResponse)
async def get_user_by_id(
    user_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(role_required(["admin"]))
):
    """Get user by ID (Admin only)"""
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    return UserResponse(
        id=user.id,
        username=user.username,
        first_name=user.first_name,
        last_name=user.last_name,
        epf_no=user.epf_no,
        full_name=user.full_name,
        role=user.role,
        is_active=user.is_active,
        created_at=user.created_at,
        last_login=user.last_login
    )


# ==================== POST ENDPOINTS ====================

@router.post("/register", response_model=UserResponse)
async def register_user(
    user_data: UserCreate,
    request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(role_required(["admin"]))
):
    """Register new user (Admin only)"""

    # ===== VALIDATION =====

    # Validate EPF - numbers only, max 5 digits
    if not validate_epf(user_data.epf_no):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="EPF No must be 1-5 digits (numbers only)"
        )

    # Validate First Name
    if not validate_name(user_data.first_name):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="First name must contain only letters, spaces, and hyphens"
        )

    # Validate Last Name
    if not validate_name(user_data.last_name):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Last name must contain only letters, spaces, and hyphens"
        )

    # Validate Password against the shared policy, including a check that
    # it does not embed the new user's own name.
    password_problem = check_password(
        user_data.password,
        first_name=user_data.first_name,
        last_name=user_data.last_name,
    )
    if password_problem:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=password_problem,
        )

    # Generate username
    username = f"{user_data.first_name.lower()}-{user_data.epf_no.lower()}"

    # Check if username or EPF already exists
    existing_user = db.query(User).filter(
        (User.username == username) | (User.epf_no == user_data.epf_no)
    ).first()

    if existing_user:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Username or EPF No already exists"
        )

    # ===== CREATE USER =====

    # Prepare new user data for audit (EMAIL REMOVED)
    new_user_data = {
        "first_name": user_data.first_name,
        "last_name": user_data.last_name,
        "epf_no": user_data.epf_no.upper(),
        "username": username,
        "role": user_data.role.value
    }

    hashed_password = get_password_hash(user_data.password)
    new_user = User(
        username=username,
        first_name=user_data.first_name,
        last_name=user_data.last_name,
        epf_no=user_data.epf_no.upper(),
        hashed_password=hashed_password,
        role=user_data.role,
        is_verified=True,
        is_active=True
    )

    db.add(new_user)
    db.commit()
    db.refresh(new_user)

    # Log user creation with detailed info (EMAIL REMOVED)
    AuditLogger.log(
        db=db,
        user_id=current_user.id,
        username=current_user.username,
        user_role=current_user.role.value,
        action=AuditActions.USER_CREATE,
        entity_type="USER",
        entity_id=new_user.id,
        new_value=json.dumps(new_user_data, indent=2),
        details=f"Admin {current_user.username} created new user: {new_user.username} (Role: {new_user.role.value})",
        request=request
    )

    # Return user response (EMAIL REMOVED)
    return UserResponse(
        id=new_user.id,
        username=new_user.username,
        first_name=new_user.first_name,
        last_name=new_user.last_name,
        epf_no=new_user.epf_no,
        full_name=new_user.full_name,
        role=new_user.role,
        is_active=new_user.is_active,
        created_at=new_user.created_at,
        last_login=new_user.last_login
    )


# ==================== PUT ENDPOINTS ====================

@router.put("/{user_id}", response_model=UserResponse)
async def update_user(
    user_id: int,
    user_data: UserUpdate,
    request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(role_required(["admin"]))
):
    """Update user information (Admin only)"""

    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    # Prevent changing own role or status
    if user.id == current_user.id:
        if user_data.role is not None or user_data.is_active is not None:
            raise HTTPException(
                status_code=400, 
                detail="Cannot change your own role or status"
            )

    # ===== VALIDATE EPF IF PROVIDED =====
    if user_data.epf_no is not None:
        if not validate_epf(user_data.epf_no):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="EPF No must be 1-5 digits (numbers only)"
            )

    # Validate names if provided
    if user_data.first_name is not None and not validate_name(user_data.first_name):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="First name must contain only letters, spaces, and hyphens"
        )

    if user_data.last_name is not None and not validate_name(user_data.last_name):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Last name must contain only letters, spaces, and hyphens"
        )

    # ===== TRACK CHANGES =====
    changes = []
    old_values = {}
    new_values = {}

    # Track first name change
    if user_data.first_name is not None and user_data.first_name != user.first_name:
        old_values['first_name'] = user.first_name
        new_values['first_name'] = user_data.first_name
        changes.append(f"first_name: '{user.first_name}' -> '{user_data.first_name}'")
        user.first_name = user_data.first_name

    # Track last name change
    if user_data.last_name is not None and user_data.last_name != user.last_name:
        old_values['last_name'] = user.last_name
        new_values['last_name'] = user_data.last_name
        changes.append(f"last_name: '{user.last_name}' -> '{user_data.last_name}'")
        user.last_name = user_data.last_name

    # Track EPF No change
    if user_data.epf_no is not None:
        epf_changed = user_data.epf_no != user.epf_no
        if epf_changed:
            old_values['epf_no'] = user.epf_no
            new_values['epf_no'] = user_data.epf_no
            changes.append(f"epf_no: '{user.epf_no}' -> '{user_data.epf_no}'")
            user.epf_no = user_data.epf_no.upper()

            # IMPORTANT: Update username when EPF changes
            # Regenerate username from first_name and epf_no
            old_username = user.username
            new_username = f"{user.first_name.lower()}-{user_data.epf_no.lower()}"

            # Check if new username already exists (for another user)
            existing_user = db.query(User).filter(
                User.username == new_username,
                User.id != user_id
            ).first()

            if existing_user:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Username '{new_username}' already exists for another user"
                )

            user.username = new_username
            changes.append(f"username: '{old_username}' -> '{new_username}'")
            old_values['username'] = old_username
            new_values['username'] = new_username

    # Track role change
    if user_data.role is not None and user_data.role != user.role:
        old_values['role'] = user.role.value
        new_values['role'] = user_data.role.value
        changes.append(f"role: '{user.role.value}' -> '{user_data.role.value}'")
        user.role = user_data.role

    # Track status change
    if user_data.is_active is not None and user_data.is_active != user.is_active:
        old_values['is_active'] = user.is_active
        new_values['is_active'] = user_data.is_active
        changes.append(f"is_active: {user.is_active} -> {user_data.is_active}")
        user.is_active = user_data.is_active

    db.commit()
    db.refresh(user)

    # Log changes if any
    if changes:
        AuditLogger.log(
            db=db,
            user_id=current_user.id,
            username=current_user.username,
            user_role=current_user.role.value,
            action=AuditActions.USER_UPDATE,
            entity_type="USER",
            entity_id=user.id,
            old_value=json.dumps(old_values, indent=2) if old_values else None,
            new_value=json.dumps(new_values, indent=2) if new_values else None,
            details=f"Admin {current_user.username} updated user {user.username}: {', '.join(changes)}",
            request=request
        )

    # Return the updated user (EMAIL REMOVED)
    return UserResponse(
        id=user.id,
        username=user.username,
        first_name=user.first_name,
        last_name=user.last_name,
        epf_no=user.epf_no,
        full_name=user.full_name,
        role=user.role,
        is_active=user.is_active,
        created_at=user.created_at,
        last_login=user.last_login
    )


@router.put("/{user_id}/reset-password", response_model=MessageResponse)
async def reset_user_password(
    user_id: int,
    password_data: UserResetPassword,
    request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(role_required(["admin"]))
):
    """Reset user password (Admin only)"""
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    # Validate new password against the shared policy, including a check
    # that it does not embed the target user's own identity.
    password_problem = check_password(
        password_data.new_password,
        username=user.username,
        first_name=user.first_name,
        last_name=user.last_name,
    )
    if password_problem:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=password_problem,
        )

    # Deliberately NOT capturing any part of the old or new hash. Storing
    # hashed_password[:50] recorded the full bcrypt salt plus most of the
    # digest into the audit table (and into every audit export).

    new_hashed_password = get_password_hash(password_data.new_password)
    user.hashed_password = new_hashed_password

    # Revoke every session AND refresh-token family for this user, so the
    # old password really is dead everywhere rather than only until the
    # current access token expires.
    revoke_all_user_access(db, user_id)

    # Log password reset with detailed info (EMAIL REMOVED)
    AuditLogger.log(
        db=db,
        user_id=current_user.id,
        username=current_user.username,
        user_role=current_user.role.value,
        action=AuditActions.PASSWORD_RESET,
        entity_type="USER",
        entity_id=user.id,
        old_value="[redacted]",
        new_value="[redacted]",
        details=f"Admin {current_user.username} reset password for user: {user.username} (ID: {user.id})",
        request=request
    )

    return MessageResponse(
        message=f"Password reset successfully for user: {user.username}",
        success=True
    )


# ==================== DELETE ENDPOINTS ====================

@router.delete("/{user_id}", response_model=MessageResponse)
async def delete_user(
    user_id: int,
    request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(role_required(["admin"]))
):
    """Delete user (Admin only)"""
    if user_id == current_user.id:
        raise HTTPException(
            status_code=400, 
            detail="Cannot delete your own account"
        )

    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    # Store user info before deletion (EMAIL REMOVED)
    deleted_user_info = {
        "username": user.username,
        "full_name": f"{user.first_name} {user.last_name}",
        "epf_no": user.epf_no,
        "role": user.role.value
    }

    username = user.username

    # Revoke first (so any in-flight refresh cookie is dead even if the
    # delete below is rolled back), then remove the credential rows. These
    # tables carry no FK to users, so nothing cascades for us.
    revoke_all_user_access(db, user_id)
    db.query(UserSession).filter(UserSession.user_id == user_id).delete()
    db.query(RefreshToken).filter(RefreshToken.user_id == user_id).delete()
    # Delete the user
    db.delete(user)
    db.commit()

    # Log user deletion with detailed info (EMAIL REMOVED)
    AuditLogger.log(
        db=db,
        user_id=current_user.id,
        username=current_user.username,
        user_role=current_user.role.value,
        action=AuditActions.USER_DELETE,
        entity_type="USER",
        entity_id=user_id,
        old_value=json.dumps(deleted_user_info, indent=2),
        details=f"Admin {current_user.username} deleted user: {username}",
        request=request
    )

    return MessageResponse(
        message=f"User {username} deleted successfully",
        success=True
    )


@router.put("/{user_id}/toggle-status", response_model=MessageResponse)
async def toggle_user_status(
    user_id: int,
    request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(role_required(["admin"]))
):
    """Activate/Deactivate user (Admin only)"""
    if user_id == current_user.id:
        raise HTTPException(
            status_code=400, 
            detail="Cannot change your own status"
        )

    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    old_status = user.is_active
    user.is_active = not user.is_active
    db.commit()

    action = AuditActions.USER_ACTIVATE if user.is_active else AuditActions.USER_DEACTIVATE

    if not user.is_active:
        # Deactivation must revoke refresh tokens as well; otherwise the
        # user could silently refresh their way back into a live access
        # token even though the account is disabled.
        revoke_all_user_access(db, user_id)

    # Log status change with detailed info (EMAIL REMOVED)
    AuditLogger.log(
        db=db,
        user_id=current_user.id,
        username=current_user.username,
        user_role=current_user.role.value,
        action=action,
        entity_type="USER",
        entity_id=user.id,
        old_value=f"Status: {'Active' if old_status else 'Inactive'}",
        new_value=f"Status: {'Active' if user.is_active else 'Inactive'}",
        details=f"Admin {current_user.username} changed status of user {user.username} from {'Active' if old_status else 'Inactive'} to {'Active' if user.is_active else 'Inactive'}",
        request=request
    )

    status_label = "activated" if user.is_active else "deactivated"
    return MessageResponse(message=f"User {status_label} successfully", success=True)