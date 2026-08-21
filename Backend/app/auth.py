# backend/app/auth.py
from fastapi import HTTPException, status, Depends
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from sqlalchemy.orm import Session
from datetime import datetime
from typing import Optional

from app.database import get_db, User, UserSession
from app.utils.security import decode_access_token, token_expiry_to_datetime
from app.utils.cache import TokenCache

security = HTTPBearer()


def _resolve_session_user(payload: dict, db: Session) -> Optional[User]:
    """
    Shared validation for an already-decoded access token payload:
    expiry -> revocation blacklist -> DB session -> active user.

    Returns the User on success, None on any failure. Both the HTTP
    dependency and the WebSocket helpers run through this so the three
    call sites can never drift apart on which checks they perform (the
    WebSocket copies previously skipped the blacklist check entirely).
    """
    # jose already enforces exp during decode, but keep this as a defensive
    # second check in case that ever changes.
    expires_at = token_expiry_to_datetime(payload.get("exp"))
    if expires_at and datetime.utcnow() > expires_at:
        return None

    # Instant-revocation check: logout / password-change / theft-response
    # blacklist a token's jti here so it stops working immediately instead
    # of waiting out its (short) natural expiry.
    jti = payload.get("jti")
    if jti and TokenCache.is_access_blacklisted(jti):
        return None

    user_id = payload.get("sub")
    session_token = payload.get("session_token")
    if not user_id or not session_token:
        return None

    try:
        user_id = int(user_id)
    except (TypeError, ValueError):
        return None

    # Validate session in database
    user_session = db.query(UserSession).filter(
        UserSession.session_token == session_token,
        UserSession.user_id == user_id,
        UserSession.is_revoked == False
    ).first()

    if not user_session or user_session.expires_at < datetime.utcnow():
        return None

    return db.query(User).filter(User.id == user_id, User.is_active == True).first()


async def get_current_user(
    credentials: HTTPAuthorizationCredentials = Depends(security),
    db: Session = Depends(get_db)
) -> User:
    """Get current user from JWT token with session validation"""
    # Decode JWT (signature, algorithm, issuer, audience, and type="access"
    # are all verified inside decode_access_token)
    payload = decode_access_token(credentials.credentials)
    if not payload:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid authentication token",
            headers={"WWW-Authenticate": "Bearer"},
        )

    user = _resolve_session_user(payload, db)
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session is invalid, expired, or revoked",
            headers={"WWW-Authenticate": "Bearer"},
        )

    return user


def role_required(allowed_roles: list[str]):
    """Role-based access control decorator"""
    async def role_checker(current_user: User = Depends(get_current_user)):
        if current_user.role.value not in allowed_roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Role {current_user.role.value} not authorized. Required: {allowed_roles}"
            )
        return current_user
    return role_checker


# ==================== WEBSOCKET AUTHENTICATION ====================

def get_current_user_ws_sync(token: str, db: Session) -> Optional[User]:
    """
    Resolve a User from a WebSocket access token.
    Returns the User if the token and its session are valid, else None.
    """
    payload = decode_access_token(token)
    if not payload:
        return None
    return _resolve_session_user(payload, db)


async def get_current_user_ws(token: str, db: Session) -> Optional[User]:
    """Async-callable alias of get_current_user_ws_sync (no awaiting I/O)."""
    return get_current_user_ws_sync(token, db)


def get_user_full_name(user: User) -> str:
    """Get user's full name"""
    return f"{user.first_name} {user.last_name}"


def get_user_role_display(user: User) -> str:
    """Get user role display name"""
    role_map = {
        'admin': 'Administrator',
        'marketing_agent': 'Marketing Agent',
        'agent': 'Support Agent'
    }
    return role_map.get(user.role.value, user.role.value)
