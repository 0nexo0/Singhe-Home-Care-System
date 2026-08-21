# backend/app/schemas.py
from pydantic import BaseModel, Field, validator
from datetime import datetime
from typing import Optional
from enum import Enum
import re

from app.config import settings
from app.utils.password_policy import check_password


class UserRoleEnum(str, Enum):
    ADMIN = "admin"
    MARKETING_AGENT = "marketing_agent"
    AGENT = "agent"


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


def validate_username(username: str) -> bool:
    """
    Validate username - alphanumeric and hyphens only
    Returns True if valid, False otherwise
    """
    return bool(re.match(r'^[a-zA-Z0-9\-]+$', username))


# ==================== REQUEST SCHEMAS ====================

class UserLogin(BaseModel):
    username: str
    password: str


class ChangePassword(BaseModel):
    current_password: str
    new_password: str = Field(..., min_length=settings.PASSWORD_MIN_LENGTH)
    confirm_password: str

    @validator('new_password')
    def new_password_policy(cls, v):
        # Previously this field only had min_length=8 and no strength check
        # at all -- /auth/change-password accepted "aaaaaaaa", while
        # /users/register rejected it. Same policy everywhere now.
        problem = check_password(v)
        if problem:
            raise ValueError(problem)
        return v

    @validator('confirm_password')
    def passwords_match(cls, v, values):
        if 'new_password' in values and v != values['new_password']:
            raise ValueError('Passwords do not match')
        return v

    @validator('confirm_password')
    def not_same_as_current(cls, v, values):
        if 'current_password' in values and 'new_password' in values:
            if values['current_password'] == values['new_password']:
                raise ValueError('New password must be different from the current password')
        return v


# ==================== USER MANAGEMENT SCHEMAS ====================

class UserCreate(BaseModel):
    first_name: str = Field(..., min_length=1, max_length=50)
    last_name: str = Field(..., min_length=1, max_length=50)
    epf_no: str = Field(..., min_length=1, max_length=5)
    password: str = Field(..., min_length=settings.PASSWORD_MIN_LENGTH)
    role: UserRoleEnum = UserRoleEnum.AGENT

    @validator('epf_no')
    def epf_no_validation(cls, v):
        """Validate EPF - only digits, 1-5 characters"""
        if not validate_epf(v):
            raise ValueError('EPF No must be 1-5 digits (numbers only)')
        return v.upper()

    @validator('first_name')
    def first_name_validation(cls, v):
        """Validate first name - letters, spaces, hyphens only"""
        if not validate_name(v):
            raise ValueError('First name must contain only letters, spaces, and hyphens')
        return v.strip()

    @validator('last_name')
    def last_name_validation(cls, v):
        """Validate last name - letters, spaces, hyphens only"""
        if not validate_name(v):
            raise ValueError('Last name must contain only letters, spaces, and hyphens')
        return v.strip()

    @validator('password')
    def password_validation(cls, v):
        """Validate password strength against the shared policy."""
        problem = check_password(v)
        if problem:
            raise ValueError(problem)
        return v


class UserUpdate(BaseModel):
    first_name: Optional[str] = Field(None, min_length=1, max_length=50)
    last_name: Optional[str] = Field(None, min_length=1, max_length=50)
    epf_no: Optional[str] = Field(None, min_length=1, max_length=5)
    role: Optional[UserRoleEnum] = None
    is_active: Optional[bool] = None

    @validator('epf_no')
    def epf_no_validation(cls, v):
        """Validate EPF - only digits, 1-5 characters"""
        if v is not None and not validate_epf(v):
            raise ValueError('EPF No must be 1-5 digits (numbers only)')
        return v.upper() if v else v

    @validator('first_name')
    def first_name_validation(cls, v):
        """Validate first name - letters, spaces, hyphens only"""
        if v is not None and not validate_name(v):
            raise ValueError('First name must contain only letters, spaces, and hyphens')
        return v.strip() if v else v

    @validator('last_name')
    def last_name_validation(cls, v):
        """Validate last name - letters, spaces, hyphens only"""
        if v is not None and not validate_name(v):
            raise ValueError('Last name must contain only letters, spaces, and hyphens')
        return v.strip() if v else v


class UserResetPassword(BaseModel):
    new_password: str = Field(..., min_length=settings.PASSWORD_MIN_LENGTH)
    confirm_password: str = Field(..., min_length=settings.PASSWORD_MIN_LENGTH)

    @validator('confirm_password')
    def passwords_match(cls, v, values):
        if 'new_password' in values and v != values['new_password']:
            raise ValueError('Passwords do not match')
        return v

    @validator('new_password')
    def password_validation(cls, v):
        """Validate password strength against the shared policy."""
        problem = check_password(v)
        if problem:
            raise ValueError(problem)
        return v


class UserDelete(BaseModel):
    confirm: bool = True


# ==================== RESPONSE SCHEMAS ====================

class UserResponse(BaseModel):
    id: int
    username: str
    first_name: str
    last_name: str
    epf_no: str
    full_name: str
    role: UserRoleEnum
    is_active: bool
    created_at: datetime
    last_login: Optional[datetime]

    class Config:
        from_attributes = True


class LoginResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_in: int
    user: UserResponse
    # NOTE: the refresh token itself is NOT in this body -- it's set as an
    # httpOnly cookie by the /login endpoint so browser JS never touches it.


class RefreshResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_in: int


class MessageResponse(BaseModel):
    message: str
    success: bool


# ==================== AUDIT SCHEMAS ====================

class AuditLogResponse(BaseModel):
    id: int
    user_id: int
    username: str
    user_role: str
    action: str
    entity_type: Optional[str] = None
    entity_id: Optional[str] = None
    entity_name: Optional[str] = None
    details: Optional[str] = None
    changes: Optional[list] = None
    old_value: Optional[dict] = None
    new_value: Optional[dict] = None
    severity: str = "INFO"
    ip_address: Optional[str] = None
    created_at: datetime

    class Config:
        from_attributes = True


# ==================== VISIT SCHEMAS ====================

class VisitResponse(BaseModel):
    id: str
    requesting_practitioner_name: Optional[str]
    patient_name: str
    patient_birthdate: Optional[str]
    patient_contact_number: Optional[str]
    patient_address_city: Optional[str]
    metabase_created_time: Optional[str]
    patient_status: str
    agent_status: str
    locked_by_agent_id: Optional[int]
    locked_by_agent_name: Optional[str] = None
    completed_by_agent_id: Optional[int] = None
    completed_by_agent_name: Optional[str] = None
    assigned_to_agent_id: Optional[int] = None
    assigned_to_agent_name: Optional[str] = None
    locked_at: Optional[datetime]
    completed_at: Optional[datetime]
    remarks: Optional[str]

    class Config:
        from_attributes = True


class LockVisitRequest(BaseModel):
    agent_id: int
    agent_name: str


class UpdateVisitRequest(BaseModel):
    agent_id: int
    agent_name: str
    patient_status: str
    remarks: Optional[str] = None


# ==================== ANALYTICS SCHEMAS ====================

class DailyStats(BaseModel):
    date: str
    total_visits: int
    new_visits: int
    completed: int
    pending: int
    unreachable: int
    line_busy: int


class StatusDistribution(BaseModel):
    name: str
    value: int
    color: str


class AgentPerformance(BaseModel):
    agent_id: int
    agent_name: str
    total_calls: int
    completed_calls: int
    completion_rate: float
    avg_call_duration: Optional[float]
    pending_calls: int
    unreachable_calls: int
    line_busy_calls: int


class AgentDetailPerformance(BaseModel):
    agent_id: int
    agent_name: str
    agent_role: str
    total_calls: int
    completed_calls: int
    pending_calls: int
    unreachable_calls: int
    line_busy_calls: int
    completion_rate: float
    avg_call_duration: Optional[float]
    total_call_time: Optional[float]
    last_active: Optional[datetime]
    daily_breakdown: list
    status_breakdown: dict
    hourly_activity: list


class AnalyticsSummary(BaseModel):
    total_visits: int
    completion_rate: float
    pending_rate: float
    avg_daily_visits: float
    most_active_city: str
    most_common_practitioner: str
    busy_hour: int
    total_agents_active: int


# ==================== FILTER SCHEMAS ====================

class ExportFilterRequest(BaseModel):
    status: str = "All"
    agent_id: str = ""
    agent_role: str = "All"
    start_date: Optional[str] = None
    end_date: Optional[str] = None
    search: str = ""
    sort_by: str = "completion_rate_desc"
    min_completion_rate: Optional[str] = None
    max_completion_rate: Optional[str] = None
    show_only_active: bool = False


class BroadcastRequest(BaseModel):
    type: str
    data: dict
    exclude_user_id: Optional[int] = None


class BroadcastAnalyticsRequest(BaseModel):
    metrics: dict
    exclude_user_id: Optional[int] = None