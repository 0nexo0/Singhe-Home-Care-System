# backend/app/utils/audit_logger.py
from sqlalchemy.orm import Session
from datetime import datetime
from app.database import AuditLog
from fastapi import Request
import logging
import json
from typing import Any, Dict, List, Optional

logger = logging.getLogger(__name__)

class AuditActions:
    # Authentication
    LOGIN = "LOGIN"
    LOGIN_FAILED = "LOGIN_FAILED"
    LOGIN_BLOCKED = "LOGIN_BLOCKED"      # request refused while a lockout is active
    LOGIN_LOCKOUT = "LOGIN_LOCKOUT"      # this failure tripped the lockout
    LOGOUT = "LOGOUT"

    # Password Management
    PASSWORD_CHANGE = "PASSWORD_CHANGE"
    PASSWORD_CHANGE_FAILED = "PASSWORD_CHANGE_FAILED"
    PASSWORD_RESET = "PASSWORD_RESET"

    # User Management
    USER_CREATE = "USER_CREATE"
    USER_UPDATE = "USER_UPDATE"
    USER_DELETE = "USER_DELETE"
    USER_ACTIVATE = "USER_ACTIVATE"
    USER_DEACTIVATE = "USER_DEACTIVATE"
    USER_ROLE_CHANGE = "USER_ROLE_CHANGE"

    # Visit Management (Only action logs, not view logs)
    VISIT_CREATE = "VISIT_CREATE"
    VISIT_UPDATE = "VISIT_UPDATE"
    VISIT_LOCK = "VISIT_LOCK"
    VISIT_UNLOCK = "VISIT_UNLOCK"
    VISIT_BULK_UPDATE = "VISIT_BULK_UPDATE"

    # Data Operations
    DATA_EXPORT = "DATA_EXPORT"
    DATA_IMPORT = "DATA_IMPORT"

    # Security Events
    SUSPICIOUS_ACTIVITY = "SUSPICIOUS_ACTIVITY"
    SECURITY_ALERT = "SECURITY_ALERT"

    # Token lifecycle
    REFRESH_TOKEN_REUSE_DETECTED = "REFRESH_TOKEN_REUSE_DETECTED"


class AuditSeverity:
    INFO = "INFO"
    WARNING = "WARNING"
    ERROR = "ERROR"
    CRITICAL = "CRITICAL"


class AuditLogger:
    """Enhanced audit logging with detailed field change tracking"""

    @staticmethod
    def log(
        db: Session,
        user_id: int,
        username: str,
        user_role: str,
        action: str,
        entity_type: str = None,
        entity_id: str = None,
        entity_name: str = None,
        old_value: Any = None,
        new_value: Any = None,
        changes: List[Dict] = None,
        details: str = None,
        metadata: Dict = None,
        request: Request = None,
        severity: str = AuditSeverity.INFO,
        ip_address: str = None
    ):
        """Create an enhanced audit log entry with complete information"""
        try:
            # Format changes for storage
            changes_formatted = None
            if changes:
                changes_formatted = json.dumps(changes, indent=2, default=str)

            # Build metadata with request information
            audit_metadata = {
                "timestamp": datetime.utcnow().isoformat(),
                "severity": severity,
                "entity_name": entity_name,
                "user_agent": request.headers.get("user-agent", "")[:255] if request else None,
                "endpoint": request.url.path if request else None,
                "method": request.method if request else None,
            }

            # Merge with provided metadata
            if metadata:
                audit_metadata.update(metadata)

            # Format old/new values as JSON for structured storage
            old_value_json = json.dumps(old_value, indent=2, default=str) if old_value and isinstance(old_value, dict) else old_value
            new_value_json = json.dumps(new_value, indent=2, default=str) if new_value and isinstance(new_value, dict) else new_value

            # Get IP address from request if not provided.
            # request.client is Optional in the ASGI spec and is None for
            # some transports, so `.host` on it raised AttributeError --
            # which was swallowed below and silently dropped the audit row.
            if not ip_address and request and request.client:
                ip_address = request.client.host

            # Truncate long values for database storage
            def truncate(value, max_len=5000):
                if value and len(str(value)) > max_len:
                    return str(value)[:max_len] + "..."
                return value

            audit_entry = AuditLog(
                user_id=user_id,
                username=username,
                user_role=user_role,
                action=action,
                entity_type=entity_type,
                entity_id=str(entity_id) if entity_id else None,
                old_value=truncate(old_value_json),
                new_value=truncate(new_value_json),
                details=details,
                changes=truncate(changes_formatted),
                audit_metadata=json.dumps(audit_metadata, indent=2, default=str),
                severity=severity,
                ip_address=ip_address,
                user_agent=str(request.headers.get("user-agent"))[:255] if request else None,
                created_at=datetime.utcnow()
            )

            db.add(audit_entry)
            db.commit()

            logger.info(f"Audit log created: {action} by {username}")

        except Exception as e:
            logger.error(f"Failed to create audit log: {e}")
            db.rollback()

    @staticmethod
    def log_user_status_change(
        db: Session,
        performed_by_id: int,
        performed_by_name: str,
        performed_by_role: str,
        action: str,
        target_user_id: int,
        target_user_name: str,
        target_user_role: str,
        old_status: str,
        new_status: str,
        request: Request = None
    ):
        """Log user status changes with clear context"""

        description = f"{performed_by_role} {performed_by_name} changed status of user {target_user_name} ({target_user_role}) from {old_status} to {new_status}"

        changes = [{
            "field": "status",
            "before": old_status,
            "after": new_status
        }]

        metadata = {
            "performed_by": {
                "id": performed_by_id,
                "name": performed_by_name,
                "role": performed_by_role
            },
            "target_user": {
                "id": target_user_id,
                "name": target_user_name,
                "role": target_user_role
            },
            "status_change": {
                "from": old_status,
                "to": new_status
            }
        }

        AuditLogger.log(
            db=db,
            user_id=performed_by_id,
            username=performed_by_name,
            user_role=performed_by_role,
            action=action,
            entity_type="USER",
            entity_id=str(target_user_id),
            entity_name=target_user_name,
            details=description,
            changes=changes,
            metadata=metadata,
            request=request
        )