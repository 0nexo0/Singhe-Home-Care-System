# backend/app/routers/audit_logs.py - COMPLETE WITH WEBSOCKET REAL-TIME BROADCASTING
from fastapi import APIRouter, Depends, HTTPException, status, Query, Request, BackgroundTasks
from sqlalchemy.orm import Session
from sqlalchemy import func, or_, desc
from typing import List, Optional
from datetime import datetime, timedelta
from collections import defaultdict
from pydantic import BaseModel
import json
import httpx
import logging

from app.database import get_db, User, AuditLog
from app.auth import role_required
from app.utils.audit_logger import AuditLogger, AuditActions
from app.config import settings
import os

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/audit-logs", tags=["Audit Logs"])

# WebSocket Server Configuration
WEBSOCKET_SERVER_URL = os.getenv("WEBSOCKET_SERVER_URL", "http://localhost:8001")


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
    changes: Optional[List[dict]] = None
    old_value: Optional[dict] = None
    new_value: Optional[dict] = None
    severity: str = "INFO"
    ip_address: Optional[str] = None
    created_at: datetime

    class Config:
        from_attributes = True


# ==================== WEBSOCKET BROADCAST HELPERS ====================

async def broadcast_audit_event(audit_entry: dict, exclude_user_id: int = None):
    """Broadcast audit log event to WebSocket server (admins only)"""
    try:
        async with httpx.AsyncClient(timeout=2.0) as client:
            response = await client.post(
                f"{WEBSOCKET_SERVER_URL}/broadcast",
                json={
                    "type": "AUDIT_EVENT",
                    "data": audit_entry,
                    "exclude_user_id": exclude_user_id
                },
                headers={"X-Internal-Secret": settings.INTERNAL_SERVICE_SECRET}
            )
            if response.status_code == 200:
                logger.debug(f"✅ Broadcasted audit event to WebSocket server")
            else:
                logger.warning(f"Audit broadcast returned status {response.status_code}")
    except httpx.ConnectError:
        logger.debug(f"WebSocket server not available at {WEBSOCKET_SERVER_URL}")
    except Exception as e:
        logger.error(f"Failed to broadcast audit event: {e}")


async def broadcast_security_alert(alert: dict, severity: str = "WARNING"):
    """Broadcast security alerts to all admin users"""
    try:
        async with httpx.AsyncClient(timeout=2.0) as client:
            await client.post(
                f"{WEBSOCKET_SERVER_URL}/broadcast",
                json={
                    "type": "SECURITY_ALERT",
                    "data": {
                        "alert": alert,
                        "severity": severity,
                        "timestamp": datetime.utcnow().isoformat()
                    }
                },
                headers={"X-Internal-Secret": settings.INTERNAL_SERVICE_SECRET}
            )
            logger.info(f"🔔 Security alert broadcasted: {alert.get('message', 'Unknown')}")
    except Exception as e:
        logger.error(f"Failed to broadcast security alert: {e}")


# ==================== AUDIT LOG ENDPOINTS ====================

@router.get("/", response_model=List[AuditLogResponse])
async def get_audit_logs(
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=500),
    action: Optional[str] = None,
    user_id: Optional[int] = None,
    user_role: Optional[str] = None,
    username: Optional[str] = None,
    entity_type: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    search: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(role_required(["admin"]))
):
    """Get enhanced audit logs with advanced filtering"""
    query = db.query(AuditLog)

    # Apply filters
    if action:
        query = query.filter(AuditLog.action == action)
    if user_id:
        query = query.filter(AuditLog.user_id == user_id)
    if user_role:
        query = query.filter(AuditLog.user_role == user_role)
    if username:
        query = query.filter(AuditLog.username == username)
    if entity_type:
        query = query.filter(AuditLog.entity_type == entity_type)
    if start_date:
        try:
            start = datetime.fromisoformat(start_date)
            query = query.filter(AuditLog.created_at >= start)
        except ValueError:
            pass
    if end_date:
        try:
            end = datetime.fromisoformat(end_date)
            query = query.filter(AuditLog.created_at <= end)
        except ValueError:
            pass
    if search:
        query = query.filter(
            or_(
                AuditLog.username.contains(search),
                AuditLog.action.contains(search),
                AuditLog.details.contains(search),
                AuditLog.entity_type.contains(search),
                AuditLog.entity_id.contains(search)
            )
        )

    query = query.order_by(desc(AuditLog.created_at))
    logs = query.offset(skip).limit(limit).all()

    result = []
    for log in logs:
        log_dict = {
            "id": log.id,
            "user_id": log.user_id,
            "username": log.username,
            "user_role": log.user_role,
            "action": log.action,
            "entity_type": log.entity_type,
            "entity_id": log.entity_id,
            "entity_name": None,
            "details": log.details,
            "severity": log.severity or "INFO",
            "ip_address": log.ip_address,
            "created_at": log.created_at,
            "changes": None,
            "old_value": None,
            "new_value": None
        }

        if log.audit_metadata:
            try:
                metadata = json.loads(log.audit_metadata)
                log_dict["entity_name"] = metadata.get("entity_name")
            except:
                pass

        if log.changes:
            try:
                changes_data = json.loads(log.changes)
                formatted_changes = []
                for change in changes_data:
                    if isinstance(change, dict):
                        formatted_changes.append({
                            "field": change.get("field", ""),
                            "before": change.get("before", change.get("old", "")),
                            "after": change.get("after", change.get("new", ""))
                        })
                log_dict["changes"] = formatted_changes if formatted_changes else None
            except:
                pass

        if log.old_value:
            try:
                log_dict["old_value"] = json.loads(log.old_value)
            except:
                log_dict["old_value"] = {"raw": str(log.old_value)[:500]}

        if log.new_value:
            try:
                log_dict["new_value"] = json.loads(log.new_value)
            except:
                log_dict["new_value"] = {"raw": str(log.new_value)[:500]}

        result.append(AuditLogResponse(**log_dict))

    return result


@router.get("/stats")
async def get_audit_stats(
    days: int = Query(7, ge=1, le=30),
    db: Session = Depends(get_db),
    current_user: User = Depends(role_required(["admin"]))
):
    """Get audit statistics for dashboard"""
    start_date = datetime.utcnow() - timedelta(days=days)

    total_logs = db.query(func.count(AuditLog.id)).filter(
        AuditLog.created_at >= start_date
    ).scalar() or 0

    action_counts = db.query(
        AuditLog.action, func.count(AuditLog.id)
    ).filter(
        AuditLog.created_at >= start_date
    ).group_by(AuditLog.action).all()

    logs_by_action = {a[0]: a[1] for a in action_counts}

    severity_counts = db.query(
        AuditLog.severity, func.count(AuditLog.id)
    ).filter(
        AuditLog.created_at >= start_date,
        AuditLog.severity.isnot(None)
    ).group_by(AuditLog.severity).all()

    logs_by_severity = {s[0]: s[1] for s in severity_counts} if severity_counts else {"INFO": total_logs}

    user_activity = db.query(
        AuditLog.user_id,
        AuditLog.username,
        func.count(AuditLog.id).label('count')
    ).filter(
        AuditLog.created_at >= start_date
    ).group_by(AuditLog.user_id, AuditLog.username).order_by(
        func.count(AuditLog.id).desc()
    ).limit(10).all()

    logs_by_user = [
        {"user_id": u[0], "username": u[1], "count": u[2]}
        for u in user_activity
    ]

    recent_logs = db.query(AuditLog).filter(
        AuditLog.created_at >= start_date
    ).order_by(desc(AuditLog.created_at)).limit(20).all()

    recent_activity = [
        {
            "id": log.id,
            "username": log.username,
            "action": log.action,
            "details": log.details,
            "created_at": log.created_at.isoformat()
        }
        for log in recent_logs
    ]

    failed_logins = db.query(func.count(AuditLog.id)).filter(
        AuditLog.created_at >= start_date,
        AuditLog.action == "LOGIN_FAILED"
    ).scalar() or 0

    password_changes = db.query(func.count(AuditLog.id)).filter(
        AuditLog.created_at >= start_date,
        AuditLog.action.in_(["PASSWORD_CHANGE", "PASSWORD_RESET"])
    ).scalar() or 0

    # Get critical events count
    critical_events = db.query(func.count(AuditLog.id)).filter(
        AuditLog.created_at >= start_date,
        AuditLog.severity == "CRITICAL"
    ).scalar() or 0

    return {
        "total_logs": total_logs,
        "logs_by_action": logs_by_action,
        "logs_by_severity": logs_by_severity,
        "logs_by_user": logs_by_user,
        "recent_activity": recent_activity,
        "security_events": {
            "failed_logins": failed_logins,
            "password_changes": password_changes,
            "critical_events": critical_events
        },
        "timestamp": datetime.utcnow().isoformat()
    }


@router.get("/actions")
async def get_available_actions(
    db: Session = Depends(get_db),
    current_user: User = Depends(role_required(["admin"]))
):
    """Get list of all unique actions"""
    actions = db.query(AuditLog.action).distinct().all()
    return sorted([a[0] for a in actions])


@router.get("/dashboard-summary")
async def get_dashboard_summary(
    db: Session = Depends(get_db),
    current_user: User = Depends(role_required(["admin"]))
):
    """Get quick dashboard summary metrics"""
    today_start = datetime.utcnow().replace(hour=0, minute=0, second=0, microsecond=0)
    week_start = datetime.utcnow() - timedelta(days=7)
    yesterday_start = (datetime.utcnow() - timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)

    total_today = db.query(func.count(AuditLog.id)).filter(
        AuditLog.created_at >= today_start
    ).scalar() or 0

    total_yesterday = db.query(func.count(AuditLog.id)).filter(
        AuditLog.created_at >= yesterday_start,
        AuditLog.created_at < today_start
    ).scalar() or 0

    activity_percentage_change = 0
    if total_yesterday > 0:
        activity_percentage_change = round(((total_today - total_yesterday) / total_yesterday) * 100, 2)

    total_week = db.query(func.count(AuditLog.id)).filter(
        AuditLog.created_at >= week_start
    ).scalar() or 0

    unique_users = db.query(AuditLog.user_id).filter(
        AuditLog.created_at >= week_start
    ).distinct().count()

    security_alerts = db.query(func.count(AuditLog.id)).filter(
        AuditLog.created_at >= week_start,
        AuditLog.severity.in_(["ERROR", "CRITICAL"])
    ).scalar() or 0

    failed_logins = db.query(func.count(AuditLog.id)).filter(
        AuditLog.created_at >= week_start,
        AuditLog.action == "LOGIN_FAILED"
    ).scalar() or 0

    password_changes = db.query(func.count(AuditLog.id)).filter(
        AuditLog.created_at >= week_start,
        AuditLog.action.in_(["PASSWORD_CHANGE", "PASSWORD_RESET"])
    ).scalar() or 0

    # Now that exports are actually logged, report the real count rather
    # than the hardcoded 0 this used to return.
    data_exports = db.query(func.count(AuditLog.id)).filter(
        AuditLog.created_at >= week_start,
        AuditLog.action == AuditActions.DATA_EXPORT
    ).scalar() or 0

    # Get most active user
    most_active_user = db.query(
        AuditLog.username,
        func.count(AuditLog.id).label('count')
    ).filter(
        AuditLog.created_at >= week_start
    ).group_by(AuditLog.username).order_by(
        func.count(AuditLog.id).desc()
    ).first()

    return {
        "total_activities_today": total_today,
        "total_activities_week": total_week,
        "unique_users_active": unique_users,
        "security_alerts_count": security_alerts,
        "failed_logins_count": failed_logins,
        "password_changes_count": password_changes,
        "data_exports_count": data_exports,
        "activity_percentage_change": activity_percentage_change,
        "most_active_user": most_active_user[0] if most_active_user else "N/A",
        "most_active_user_count": most_active_user[1] if most_active_user else 0,
        "timestamp": datetime.utcnow().isoformat()
    }


@router.get("/recent")
async def get_recent_audit_events(
    limit: int = Query(50, ge=1, le=200),
    db: Session = Depends(get_db),
    current_user: User = Depends(role_required(["admin"]))
):
    """Get recent audit events for real-time display"""
    recent_logs = db.query(AuditLog).order_by(
        desc(AuditLog.created_at)
    ).limit(limit).all()

    return [
        {
            "id": log.id,
            "username": log.username,
            "user_role": log.user_role,
            "action": log.action,
            "entity_type": log.entity_type,
            "entity_name": None,
            "details": log.details,
            "severity": log.severity or "INFO",
            "created_at": log.created_at.isoformat(),
            "ip_address": log.ip_address
        }
        for log in recent_logs
    ]


@router.get("/export")
async def export_audit_logs(
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    format: str = Query("json", pattern="^(json|csv)$"),  # regex= is deprecated in this FastAPI version
    limit: int = Query(50000, ge=1, le=200000),
    db: Session = Depends(get_db),
    current_user: User = Depends(role_required(["admin"]))
):
    """
    Export audit logs in JSON or CSV format.

    Bounded by `limit`: this endpoint previously ran `.all()` with no cap,
    so exporting an un-narrowed date range materialised every audit row in
    the table into Python objects and then again into the response, which
    is an easy way for one admin click to OOM the API process.
    """
    query = db.query(AuditLog)

    if start_date:
        try:
            start = datetime.fromisoformat(start_date)
            query = query.filter(AuditLog.created_at >= start)
        except ValueError:
            pass

    if end_date:
        try:
            end = datetime.fromisoformat(end_date)
            query = query.filter(AuditLog.created_at <= end)
        except ValueError:
            pass

    logs = query.order_by(desc(AuditLog.created_at)).limit(limit).all()

    export_data = []
    for log in logs:
        export_data.append({
            "id": log.id,
            "user_id": log.user_id,
            "username": log.username,
            "user_role": log.user_role,
            "action": log.action,
            "entity_type": log.entity_type,
            "entity_id": log.entity_id,
            "details": log.details,
            "severity": log.severity,
            "ip_address": log.ip_address,
            "created_at": log.created_at.isoformat()
        })

    # An export is itself an auditable data-access event; DATA_EXPORT was
    # defined in AuditActions but never actually recorded, which is why
    # the dashboard's data_exports_count is hardcoded to 0.
    try:
        AuditLogger.log(
            db=db,
            user_id=current_user.id,
            username=current_user.username,
            user_role=current_user.role.value,
            action=AuditActions.DATA_EXPORT,
            entity_type="AUDIT_LOG",
            details=(
                f"Admin {current_user.username} exported {len(export_data)} "
                f"audit log record(s) as {format.upper()}"
            ),
            metadata={
                "format": format,
                "start_date": start_date,
                "end_date": end_date,
                "row_count": len(export_data),
                "limit": limit,
            },
            severity="INFO",
        )
    except Exception as e:
        logger.error(f"Failed to record DATA_EXPORT audit entry: {e}")

    if format == "json":
        return export_data
    else:
        # CSV format
        import csv
        from fastapi.responses import StreamingResponse
        import io

        output = io.StringIO()
        if export_data:
            writer = csv.DictWriter(output, fieldnames=export_data[0].keys())
            writer.writeheader()
            writer.writerows(export_data)

        response = StreamingResponse(
            iter([output.getvalue()]),
            media_type="text/csv",
            headers={"Content-Disposition": f"attachment; filename=audit_logs_{datetime.utcnow().strftime('%Y%m%d_%H%M%S')}.csv"}
        )
        return response


# ==================== WEBSOCKET BROADCAST ENDPOINTS ====================

@router.post("/broadcast")
async def broadcast_audit_update(
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User = Depends(role_required(["admin"]))
):
    """Manually broadcast current audit statistics to all admin WebSocket clients"""

    # Get latest audit stats
    week_start = datetime.utcnow() - timedelta(days=7)

    stats = {
        "total_activities_week": db.query(func.count(AuditLog.id)).filter(
            AuditLog.created_at >= week_start
        ).scalar() or 0,
        "security_alerts_count": db.query(func.count(AuditLog.id)).filter(
            AuditLog.created_at >= week_start,
            AuditLog.severity.in_(["ERROR", "CRITICAL"])
        ).scalar() or 0,
        "failed_logins_count": db.query(func.count(AuditLog.id)).filter(
            AuditLog.created_at >= week_start,
            AuditLog.action == "LOGIN_FAILED"
        ).scalar() or 0,
        "timestamp": datetime.utcnow().isoformat()
    }

    # Broadcast in background
    background_tasks.add_task(broadcast_audit_event, stats)

    return {
        "success": True,
        "message": "Audit statistics broadcast triggered",
        "stats": stats
    }


@router.get("/security/alerts")
async def get_security_alerts(
    days: int = Query(7, ge=1, le=30),
    db: Session = Depends(get_db),
    current_user: User = Depends(role_required(["admin"]))
):
    """Get security alerts (failed logins, critical events, password changes)"""
    start_date = datetime.utcnow() - timedelta(days=days)

    failed_logins = db.query(AuditLog).filter(
        AuditLog.created_at >= start_date,
        AuditLog.action == "LOGIN_FAILED"
    ).order_by(desc(AuditLog.created_at)).limit(50).all()

    critical_events = db.query(AuditLog).filter(
        AuditLog.created_at >= start_date,
        AuditLog.severity == "CRITICAL"
    ).order_by(desc(AuditLog.created_at)).limit(50).all()

    password_changes = db.query(AuditLog).filter(
        AuditLog.created_at >= start_date,
        AuditLog.action.in_(["PASSWORD_CHANGE", "PASSWORD_RESET"])
    ).order_by(desc(AuditLog.created_at)).limit(50).all()

    return {
        "failed_logins": [
            {
                "id": log.id,
                "username": log.username,
                "ip_address": log.ip_address,
                "created_at": log.created_at.isoformat(),
                "details": log.details
            }
            for log in failed_logins
        ],
        "critical_events": [
            {
                "id": log.id,
                "username": log.username,
                "action": log.action,
                "details": log.details,
                "created_at": log.created_at.isoformat()
            }
            for log in critical_events
        ],
        "password_changes": [
            {
                "id": log.id,
                "username": log.username,
                "user_role": log.user_role,
                "created_at": log.created_at.isoformat()
            }
            for log in password_changes
        ],
        "summary": {
            "total_failed_logins": len(failed_logins),
            "total_critical_events": len(critical_events),
            "total_password_changes": len(password_changes)
        }
    }


@router.get("/user-activity")
async def get_user_activity_summary(
    user_id: Optional[int] = None,
    days: int = Query(30, ge=1, le=90),
    db: Session = Depends(get_db),
    current_user: User = Depends(role_required(["admin"]))
):
    """Get user activity summary for specific user or all users"""
    start_date = datetime.utcnow() - timedelta(days=days)

    query = db.query(
        AuditLog.user_id,
        AuditLog.username,
        AuditLog.user_role,
        func.count(AuditLog.id).label('total_actions'),
        func.count(func.distinct(AuditLog.action)).label('unique_actions')
    ).filter(
        AuditLog.created_at >= start_date
    )

    if user_id:
        query = query.filter(AuditLog.user_id == user_id)

    results = query.group_by(
        AuditLog.user_id, AuditLog.username, AuditLog.user_role
    ).order_by(
        func.count(AuditLog.id).desc()
    ).all()

    result_user_ids = [r[0] for r in results]

    # Two grouped queries for the whole result set, replacing three
    # queries *per user*: one for the action breakdown, and two more just
    # to read last_active (the same table was queried once to test for a
    # row and again to read it, and the existence check wasn't even
    # ordered, so it scanned without using the ordering index).
    breakdown_by_user = defaultdict(list)
    last_active_by_user = {}

    if result_user_ids:
        for owner, action, count in db.query(
            AuditLog.user_id,
            AuditLog.action,
            func.count(AuditLog.id).label('count')
        ).filter(
            AuditLog.user_id.in_(result_user_ids),
            AuditLog.created_at >= start_date
        ).group_by(AuditLog.user_id, AuditLog.action).all():
            breakdown_by_user[owner].append({"action": action, "count": count})

        last_active_by_user = {
            row[0]: row[1]
            for row in db.query(
                AuditLog.user_id, func.max(AuditLog.created_at)
            ).filter(
                AuditLog.user_id.in_(result_user_ids)
            ).group_by(AuditLog.user_id).all()
        }

    user_activities = []
    for result in results:
        last_active = last_active_by_user.get(result[0])
        user_activities.append({
            "user_id": result[0],
            "username": result[1],
            "user_role": result[2],
            "total_actions": result[3],
            "unique_actions": result[4],
            "action_breakdown": sorted(
                breakdown_by_user.get(result[0], []),
                key=lambda a: a["count"],
                reverse=True,
            )[:10],
            "last_active": last_active.isoformat() if last_active else None,
        })

    return user_activities


@router.get("/websocket-status")
async def check_websocket_status(
    current_user: User = Depends(role_required(["admin"])),
):
    """Check WebSocket server connection status for audit logs"""
    try:
        async with httpx.AsyncClient(timeout=2.0) as client:
            response = await client.get(f"{WEBSOCKET_SERVER_URL}/health")
            if response.status_code == 200:
                return {
                    "connected": True,
                    "url": WEBSOCKET_SERVER_URL,
                    "message": "WebSocket server is running",
                    "audit_broadcasting": "enabled"
                }
            else:
                return {
                    "connected": False,
                    "url": WEBSOCKET_SERVER_URL,
                    "message": f"WebSocket server returned status {response.status_code}",
                    "audit_broadcasting": "disabled"
                }
    except Exception as e:
        logger.warning(f"WebSocket status check failed: {e}")
        return {
            "connected": False,
            "url": WEBSOCKET_SERVER_URL,
            "message": "WebSocket server is unreachable",
            "audit_broadcasting": "disabled"
        }


# ==================== REAL-TIME AUDIT STREAM ====================

@router.get("/stream/recent")
async def get_realtime_audit_stream(
    since: Optional[str] = None,
    limit: int = Query(50, ge=1, le=100),
    db: Session = Depends(get_db),
    current_user: User = Depends(role_required(["admin"]))
):
    """Get audit logs since a specific timestamp (for real-time polling)"""

    query = db.query(AuditLog)

    if since:
        try:
            since_time = datetime.fromisoformat(since)
            query = query.filter(AuditLog.created_at > since_time)
        except ValueError:
            pass

    logs = query.order_by(desc(AuditLog.created_at)).limit(limit).all()

    return [
        {
            "id": log.id,
            "username": log.username,
            "user_role": log.user_role,
            "action": log.action,
            "details": log.details,
            "severity": log.severity or "INFO",
            "created_at": log.created_at.isoformat(),
            "ip_address": log.ip_address
        }
        for log in logs
    ]