# backend/app/routers/visits.py - UPDATED WITH COMPLETION AGENT TRACKING

from fastapi import APIRouter, Depends, HTTPException, status, Query, Request, Path
from sqlalchemy.orm import Session
from sqlalchemy import and_, or_
from datetime import datetime, timedelta
from typing import List, Optional
from typing_extensions import Annotated, Literal
from pydantic import BaseModel, Field, field_validator
import json
import logging
import httpx
from app.database import get_db, DBHomeVisit, User
from app.auth import role_required, get_current_user
from app.utils.audit_logger import AuditLogger, AuditActions, AuditSeverity
from app.websocket_manager import manager
from app.config import settings
import os

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/visits", tags=["Visit Management"])

# WebSocket Server Configuration
WEBSOCKET_SERVER_URL = os.getenv("WEBSOCKET_SERVER_URL", "http://localhost:8001")

# ==================== PYDANTIC MODELS ====================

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


# Visit ids come from Metabase and are numeric strings; the column is
# String(50). Bounding these at the schema layer means an oversized value
# is rejected with a 422 before it reaches a query or an audit write.
VISIT_ID_MAX = 50
REMARKS_MAX = 5000
BULK_UPDATE_MAX_IDS = 500

VALID_PATIENT_STATUSES = ('New', 'Pending Followup', 'Completed', 'Unreachable', 'Line Busy')


class LockVisitRequest(BaseModel):
    agent_id: int = Field(..., ge=1)
    agent_name: str = Field(..., min_length=1, max_length=200)


class UpdateVisitRequest(BaseModel):
    agent_id: int = Field(..., ge=1)
    agent_name: str = Field(..., min_length=1, max_length=200)
    # Constrained here as well as in the handler, so an invalid status is a
    # 422 from the schema rather than reaching the ORM and being rejected
    # by the MySQL ENUM as a 500.
    patient_status: Literal[VALID_PATIENT_STATUSES]
    remarks: Optional[str] = Field(None, max_length=REMARKS_MAX)


class BulkUpdateRequest(BaseModel):
    """
    Body for POST /bulk-update.

    Previously the endpoint took a bare `visit_ids: List[str]` with no
    length limit and no per-item limit, so a single request could ask the
    server to process an arbitrary number of ids -- each costing a SELECT,
    an audit INSERT and an outbound broadcast.
    """
    visit_ids: List[str] = Field(..., min_length=1, max_length=BULK_UPDATE_MAX_IDS)
    update_data: UpdateVisitRequest

    @field_validator('visit_ids')
    @classmethod
    def _check_ids(cls, value):
        for visit_id in value:
            if not visit_id or len(visit_id) > VISIT_ID_MAX:
                raise ValueError(f'visit id must be 1-{VISIT_ID_MAX} characters')
        # De-duplicate so a caller cannot multiply the work (and the audit
        # rows) by repeating the same id.
        return list(dict.fromkeys(value))


class VisitActionResponse(BaseModel):
    success: bool
    message: str
    visit: Optional[dict] = None


# ==================== VISIT SERIALIZATION ====================


def _agent_names_for(db: Session, visits) -> dict:
    """
    Resolve every agent id referenced by a batch of visits in ONE query.

    Each of the list endpoints used to issue up to three
    `SELECT * FROM users WHERE id = ?` queries per visit row to fill in
    locked_by / completed_by / assigned_to names, so listing 500 visits
    cost ~1500 extra round trips. One IN () query covers the whole page.
    """
    agent_ids = set()
    for visit in visits:
        for value in (
            visit.locked_by_agent_id,
            visit.completed_by_agent_id,
            visit.assigned_to_agent_id,
        ):
            if value:
                agent_ids.add(value)

    if not agent_ids:
        return {}

    return {
        row[0]: f"{row[1]} {row[2]}"
        for row in db.query(User.id, User.first_name, User.last_name)
        .filter(User.id.in_(agent_ids))
        .all()
    }


def _serialize_visit(visit, agent_names: dict) -> dict:
    """Build the VisitResponse payload for one visit from a prefetched name map."""
    return {
        "id": visit.id,
        "requesting_practitioner_name": visit.requesting_practitioner_name,
        "patient_name": visit.patient_name,
        "patient_birthdate": visit.patient_birthdate,
        "patient_contact_number": visit.patient_contact_number,
        "patient_address_city": visit.patient_address_city,
        "metabase_created_time": visit.metabase_created_time,
        "patient_status": visit.patient_status,
        "agent_status": visit.agent_status,
        "locked_by_agent_id": visit.locked_by_agent_id,
        "locked_by_agent_name": agent_names.get(visit.locked_by_agent_id),
        "completed_by_agent_id": visit.completed_by_agent_id,
        "completed_by_agent_name": agent_names.get(visit.completed_by_agent_id),
        "assigned_to_agent_id": visit.assigned_to_agent_id,
        "assigned_to_agent_name": agent_names.get(visit.assigned_to_agent_id),
        "locked_at": visit.locked_at,
        "completed_at": visit.completed_at,
        "remarks": visit.remarks,
    }


# ==================== WEBSOCKET BROADCAST HELPERS ====================

async def broadcast_to_websocket(message_type: str, data: dict, exclude_user_id: int = None):
    """Helper to broadcast messages to WebSocket server for real-time updates"""
    try:
        async with httpx.AsyncClient(timeout=2.0) as client:
            response = await client.post(
                f"{WEBSOCKET_SERVER_URL}/broadcast",
                json={
                    "type": message_type,
                    "data": data,
                    "exclude_user_id": exclude_user_id
                },
                headers={"X-Internal-Secret": settings.INTERNAL_SERVICE_SECRET}
            )
            if response.status_code == 200:
                logger.info(f"✅ Broadcasted {message_type} to WebSocket server")
            else:
                logger.warning(f"Broadcast returned status {response.status_code}")
    except httpx.ConnectError:
        logger.debug(f"WebSocket server not available at {WEBSOCKET_SERVER_URL}")
    except Exception as e:
        logger.error(f"Failed to broadcast to WebSocket: {e}")


async def broadcast_visit_lock_event(visit_id: str, locked_by_id: int, locked_by_name: str, visit_data: dict = None):
    """Broadcast visit lock event to all users"""
    await broadcast_to_websocket(
        "VISIT_LOCKED",
        {
            "visit_id": visit_id,
            "locked_by_id": locked_by_id,
            "locked_by_name": locked_by_name,
            "visit_data": visit_data
        },
        exclude_user_id=locked_by_id
    )


async def broadcast_visit_unlock_event(visit_id: str, unlocked_by_id: int):
    """Broadcast visit unlock event to all users"""
    await broadcast_to_websocket(
        "VISIT_UNLOCKED",
        {
            "visit_id": visit_id,
            "unlocked_by_id": unlocked_by_id
        },
        exclude_user_id=unlocked_by_id
    )


async def broadcast_visit_update_event(visit_id: str, updated_by_id: int, new_status: str, visit_data: dict = None):
    """Broadcast visit update event to all users"""
    await broadcast_to_websocket(
        "VISIT_UPDATED",
        {
            "visit_id": visit_id,
            "updated_by_id": updated_by_id,
            "new_status": new_status,
            "visit_data": visit_data
        },
        exclude_user_id=updated_by_id
    )


# ==================== GET ENDPOINTS ====================

@router.get("/", response_model=List[VisitResponse])
async def get_all_visits(
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=500),
    status: Optional[str] = None,
    req: Request = None,
    current_user: User = Depends(role_required(["admin", "marketing_agent", "agent"])),
    db: Session = Depends(get_db)
):
    """Get all visits with optional status filter"""
    query = db.query(DBHomeVisit)

    if status:
        query = query.filter(DBHomeVisit.patient_status == status)

    query = query.order_by(DBHomeVisit.metabase_created_time.desc())
    visits = query.offset(skip).limit(limit).all()

    # Resolve every referenced agent name in a single query (see
    # _agent_names_for) instead of 3 queries per visit row.
    agent_names = _agent_names_for(db, visits)
    result = [VisitResponse(**_serialize_visit(visit, agent_names)) for visit in visits]

    return result


@router.get("/available", response_model=List[VisitResponse])
async def get_available_visits(
    req: Request = None,
    current_user: User = Depends(role_required(["admin", "marketing_agent", "agent"])),
    db: Session = Depends(get_db)
):
    """Get visits that are not locked or lock expired (older than 15 minutes)"""
    lock_timeout = datetime.utcnow() - timedelta(minutes=15)

    visits = db.query(DBHomeVisit).filter(
        or_(
            DBHomeVisit.agent_status == 'Available',
            and_(
                DBHomeVisit.agent_status == 'Ongoing',
                DBHomeVisit.locked_at < lock_timeout
            )
        )
    ).order_by(DBHomeVisit.metabase_created_time.desc()).all()

    # Clear expired locks in a single bulk UPDATE. Reclaiming a stale lock
    # is inherently racy against a concurrent /lock, so scope the UPDATE
    # with the same predicate the read used and let the database arbitrate
    # rather than writing back attribute-by-attribute from stale objects.
    expired_visits = [
        visit.id for visit in visits
        if visit.agent_status == 'Ongoing' and visit.locked_at and visit.locked_at < lock_timeout
    ]

    if expired_visits:
        expired_count = db.query(DBHomeVisit).filter(
            DBHomeVisit.id.in_(expired_visits),
            DBHomeVisit.agent_status == 'Ongoing',
            DBHomeVisit.locked_at < lock_timeout,
        ).update(
            {"agent_status": 'Available', "locked_by_agent_id": None, "locked_at": None},
            synchronize_session=False,
        )
        db.commit()

        # Re-read the page after the commit. SQLAlchemy expires every
        # instance in the session on commit, so touching `visit.<attr>`
        # below would otherwise emit a fresh SELECT *per row* to refresh
        # it -- turning a 459-row page into 459 extra queries exactly when
        # locks expire. One re-query costs one.
        visits = db.query(DBHomeVisit).filter(
            or_(
                DBHomeVisit.agent_status == 'Available',
                and_(
                    DBHomeVisit.agent_status == 'Ongoing',
                    DBHomeVisit.locked_at < lock_timeout
                )
            )
        ).order_by(DBHomeVisit.metabase_created_time.desc()).all()

        # Broadcast expired locks being released
        for visit_id in expired_visits:
            await broadcast_visit_unlock_event(visit_id, 0)
        logger.info(f"Released {expired_count} expired locks")

    agent_names = _agent_names_for(db, visits)
    result = [VisitResponse(**_serialize_visit(visit, agent_names)) for visit in visits]

    return result


@router.get("/my-locks", response_model=List[VisitResponse])
async def get_my_locked_visits(
    req: Request = None,
    current_user: User = Depends(role_required(["admin", "marketing_agent", "agent"])),
    db: Session = Depends(get_db)
):
    """Get visits locked by current agent"""
    visits = db.query(DBHomeVisit).filter(
        DBHomeVisit.locked_by_agent_id == current_user.id,
        DBHomeVisit.agent_status == 'Ongoing'
    ).all()

    agent_names = _agent_names_for(db, visits)
    # The current user is by definition the locker here.
    agent_names[current_user.id] = f"{current_user.first_name} {current_user.last_name}"
    result = [VisitResponse(**_serialize_visit(visit, agent_names)) for visit in visits]

    return result


# ==================== STATS ENDPOINTS ====================

@router.get("/stats/summary")
async def get_visits_summary(
    current_user: User = Depends(role_required(["admin", "marketing_agent", "agent"])),
    db: Session = Depends(get_db)
):
    """Get summary statistics for visits"""
    from sqlalchemy import func

    # Previously seven separate full-table COUNT(*) queries; now two
    # GROUP BY passes over the same table.
    status_counts = {
        row[0]: row[1]
        for row in db.query(
            DBHomeVisit.patient_status, func.count(DBHomeVisit.id)
        ).group_by(DBHomeVisit.patient_status).all()
    }
    agent_status_counts = {
        row[0]: row[1]
        for row in db.query(
            DBHomeVisit.agent_status, func.count(DBHomeVisit.id)
        ).group_by(DBHomeVisit.agent_status).all()
    }

    total = sum(status_counts.values())
    new = status_counts.get("New", 0)
    pending = status_counts.get("Pending Followup", 0)
    completed = status_counts.get("Completed", 0)
    unreachable = status_counts.get("Unreachable", 0)
    line_busy = status_counts.get("Line Busy", 0)
    ongoing = agent_status_counts.get("Ongoing", 0)

    # Get agent completion stats
    completed_by_agent = db.query(
        DBHomeVisit.completed_by_agent_id,
        func.count(DBHomeVisit.id).label('count')
    ).filter(
        DBHomeVisit.completed_by_agent_id.isnot(None),
        DBHomeVisit.patient_status == "Completed"
    ).group_by(DBHomeVisit.completed_by_agent_id).all()

    # One IN () lookup instead of a SELECT per agent.
    stat_agent_ids = [row[0] for row in completed_by_agent]
    stat_agent_names = {
        row[0]: f"{row[1]} {row[2]}"
        for row in db.query(User.id, User.first_name, User.last_name)
        .filter(User.id.in_(stat_agent_ids)).all()
    } if stat_agent_ids else {}

    agent_completion_stats = [
        {
            "agent_id": row[0],
            "agent_name": stat_agent_names.get(row[0], "Unknown"),
            "completed_count": row[1],
        }
        for row in completed_by_agent
    ]

    status_distribution = {
        "New": new,
        "Pending Followup": pending,
        "Completed": completed,
        "Unreachable": unreachable,
        "Line Busy": line_busy
    }

    return {
        "total": total,
        "new": new,
        "pending_followup": pending,
        "completed": completed,
        "unreachable": unreachable,
        "line_busy": line_busy,
        "ongoing_calls": ongoing,
        "status_distribution": status_distribution,
        "completion_rate": round((completed / total * 100) if total > 0 else 0, 2),
        "completed_by_agent": agent_completion_stats
    }


# ==================== POST/PUT ENDPOINTS WITH WEBSOCKET BROADCAST ====================

@router.post("/{visit_id}/lock", response_model=VisitActionResponse)
async def lock_visit(
    visit_id: Annotated[str, Path(min_length=1, max_length=VISIT_ID_MAX)],
    request: LockVisitRequest,
    req: Request,
    current_user: User = Depends(role_required(["admin", "marketing_agent", "agent"])),
    db: Session = Depends(get_db)
):
    """Lock a visit for processing by an agent with WebSocket broadcast"""

    if current_user.id != request.agent_id:
        raise HTTPException(status_code=403, detail="Agent ID mismatch")

    visit = db.query(DBHomeVisit).filter(DBHomeVisit.id == visit_id).first()
    if not visit:
        raise HTTPException(status_code=404, detail="Visit not found")

    lock_timeout = datetime.utcnow() - timedelta(minutes=15)
    old_status = visit.agent_status
    old_locked_by = visit.locked_by_agent_id
    now = datetime.utcnow()

    # Acquire the lock with a single conditional UPDATE rather than
    # read-check-then-write. The previous version had a TOCTOU window: two
    # agents pressing "start call" on the same record within the same
    # moment both read agent_status='Available', both passed the check and
    # both wrote their own id, so two people ended up calling the same
    # patient -- exactly what this lock exists to prevent. Letting the
    # database evaluate the precondition inside the UPDATE makes the
    # acquisition atomic: whoever loses matches 0 rows.
    acquired = db.query(DBHomeVisit).filter(
        DBHomeVisit.id == visit_id,
        or_(
            DBHomeVisit.agent_status != 'Ongoing',
            DBHomeVisit.locked_at.is_(None),
            DBHomeVisit.locked_at <= lock_timeout,      # stale lock, reclaimable
            DBHomeVisit.locked_by_agent_id == request.agent_id,  # re-lock own record
        ),
    ).update(
        {
            "agent_status": 'Ongoing',
            "locked_by_agent_id": request.agent_id,
            "locked_at": now,
        },
        synchronize_session=False,
    )

    if not acquired:
        db.rollback()
        # Someone else holds a live lock -- report who, from fresh state.
        current = db.query(DBHomeVisit).filter(DBHomeVisit.id == visit_id).first()
        agent_name = "Another agent"
        if current and current.locked_by_agent_id:
            locking_agent = db.query(User).filter(User.id == current.locked_by_agent_id).first()
            if locking_agent:
                agent_name = f"{locking_agent.first_name} {locking_agent.last_name}"
        raise HTTPException(
            status_code=409,
            detail=f"This record is currently being processed by {agent_name}",
        )

    # If this is a new assignment, track it (only when still unassigned)
    db.query(DBHomeVisit).filter(
        DBHomeVisit.id == visit_id,
        DBHomeVisit.assigned_to_agent_id.is_(None),
    ).update({"assigned_to_agent_id": request.agent_id}, synchronize_session=False)

    db.commit()
    db.refresh(visit)

    agent_full_name = f"{current_user.first_name} {current_user.last_name}"

    # Prepare the visit data for broadcast
    visit_data = {
        "id": visit.id,
        "patient_name": visit.patient_name,
        "patient_birthdate": visit.patient_birthdate,
        "patient_contact_number": visit.patient_contact_number,
        "patient_address_city": visit.patient_address_city,
        "requesting_practitioner_name": visit.requesting_practitioner_name,
        "metabase_created_time": visit.metabase_created_time,
        "patient_status": visit.patient_status,
        "agent_status": visit.agent_status,
        "locked_by_agent_id": visit.locked_by_agent_id,
        "locked_by_agent_name": agent_full_name,
        "locked_at": visit.locked_at.isoformat() if visit.locked_at else None,
        "remarks": visit.remarks
    }

    # Log the lock action
    AuditLogger.log(
        db=db,
        user_id=current_user.id,
        username=current_user.username,
        user_role=current_user.role.value,
        action=AuditActions.VISIT_LOCK,
        entity_type="VISIT",
        entity_id=visit_id,
        entity_name=visit.patient_name,
        old_value={"agent_status": old_status, "locked_by": old_locked_by},
        new_value={"agent_status": "Ongoing", "locked_by": agent_full_name},
        details=f"Agent {agent_full_name} locked visit for patient {visit.patient_name}",
        request=req,
        severity=AuditSeverity.INFO
    )

    # Broadcast to WebSocket server
    await broadcast_visit_lock_event(visit_id, current_user.id, agent_full_name, visit_data)

    # Also broadcast via internal manager as fallback
    try:
        await manager.broadcast_visit_lock(
            visit_id=visit_id,
            locked_by_id=current_user.id,
            locked_by_name=agent_full_name,
            visit_data=visit_data
        )
        logger.info(f"✅ Internal broadcast sent for visit {visit_id}")
    except Exception as e:
        logger.error(f"Internal WebSocket broadcast error: {e}")

    return VisitActionResponse(
        success=True,
        message="Visit locked successfully",
        visit={
            "id": visit.id,
            "patient_name": visit.patient_name,
            "locked_by": request.agent_name,
            "locked_at": visit.locked_at.isoformat()
        }
    )


@router.put("/{visit_id}/update", response_model=VisitActionResponse)
async def update_visit(
    visit_id: Annotated[str, Path(min_length=1, max_length=VISIT_ID_MAX)],
    request: UpdateVisitRequest,
    req: Request,
    current_user: User = Depends(role_required(["admin", "marketing_agent", "agent"])),
    db: Session = Depends(get_db)
):
    """Update visit status and remarks with WebSocket broadcast"""

    if current_user.id != request.agent_id:
        raise HTTPException(status_code=403, detail="Agent ID mismatch")

    visit = db.query(DBHomeVisit).filter(DBHomeVisit.id == visit_id).first()
    if not visit:
        raise HTTPException(status_code=404, detail="Visit not found")

    if visit.locked_by_agent_id != request.agent_id:
        raise HTTPException(
            status_code=403, 
            detail="You don't have permission to update this visit."
        )

    valid_statuses = ['New', 'Pending Followup', 'Completed', 'Unreachable', 'Line Busy']
    if request.patient_status not in valid_statuses:
        raise HTTPException(status_code=400, detail=f"Invalid status")

    # Update visit
    old_status = visit.patient_status
    old_remarks = visit.remarks
    old_completed_by = visit.completed_by_agent_id
    old_completed_at = visit.completed_at

    visit.patient_status = request.patient_status
    if request.remarks:
        visit.remarks = request.remarks

    # Track who completed this visit (if status is Completed)
    if request.patient_status == "Completed":
        visit.completed_by_agent_id = request.agent_id
        visit.completed_at = datetime.utcnow()
    else:
        # If status changes from Completed to something else, clear the completion tracking
        if old_status == "Completed":
            visit.completed_by_agent_id = None
            visit.completed_at = None

    # Release the lock
    visit.agent_status = 'Available'
    visit.locked_by_agent_id = None
    visit.locked_at = None

    db.commit()
    db.refresh(visit)

    agent_full_name = f"{current_user.first_name} {current_user.last_name}"

    # Prepare updated visit data
    visit_data = {
        "id": visit.id,
        "patient_name": visit.patient_name,
        "patient_status": visit.patient_status,
        "agent_status": visit.agent_status,
        "remarks": visit.remarks,
        "locked_by_agent_id": None,
        "locked_by_agent_name": None,
        "completed_by_agent_id": visit.completed_by_agent_id,
        "completed_by_agent_name": agent_full_name if visit.completed_by_agent_id else None,
        "completed_at": visit.completed_at.isoformat() if visit.completed_at else None
    }

    # Log the update action
    changes = []
    if old_status != request.patient_status:
        changes.append({"field": "patient_status", "before": old_status, "after": request.patient_status})
    if request.remarks and old_remarks != request.remarks:
        changes.append({"field": "remarks", "before": old_remarks, "after": request.remarks})

    # Add completion tracking to audit
    if request.patient_status == "Completed" and old_status != "Completed":
        changes.append({
            "field": "completed_by", 
            "before": None, 
            "after": f"{agent_full_name} (ID: {request.agent_id})"
        })
        changes.append({
            "field": "completed_at", 
            "before": None, 
            "after": datetime.utcnow().isoformat()
        })

    AuditLogger.log(
        db=db,
        user_id=current_user.id,
        username=current_user.username,
        user_role=current_user.role.value,
        action=AuditActions.VISIT_UPDATE,
        entity_type="VISIT",
        entity_id=visit_id,
        entity_name=visit.patient_name,
        old_value={
            "patient_status": old_status, 
            "remarks": old_remarks,
            "completed_by": old_completed_by
        },
        new_value={
            "patient_status": request.patient_status, 
            "remarks": request.remarks,
            "completed_by": request.agent_id if request.patient_status == "Completed" else None
        },
        changes=changes,
        details=f"Agent {agent_full_name} updated visit for patient {visit.patient_name} to status '{request.patient_status}'",
        request=req,
        severity=AuditSeverity.INFO
    )

    # BROADCAST UPDATE TO ALL USERS VIA WEBSOCKET
    await broadcast_visit_update_event(visit_id, current_user.id, request.patient_status, visit_data)
    await broadcast_visit_unlock_event(visit_id, current_user.id)

    # Also broadcast via internal manager as fallback
    try:
        await manager.broadcast_visit_update(
            visit_id=visit_id,
            updated_by_id=current_user.id,
            new_status=request.patient_status,
            visit_data=visit_data
        )
        await manager.broadcast_visit_unlock(
            visit_id=visit_id,
            unlocked_by_id=current_user.id
        )
        logger.info(f"✅ Update broadcast sent for visit {visit_id}")
    except Exception as e:
        logger.error(f"WebSocket broadcast error: {e}")

    return VisitActionResponse(
        success=True,
        message="Visit updated successfully",
        visit=visit_data
    )


@router.post("/{visit_id}/unlock", response_model=VisitActionResponse)
async def unlock_visit(
    visit_id: Annotated[str, Path(min_length=1, max_length=VISIT_ID_MAX)],
    req: Request,
    current_user: User = Depends(role_required(["admin", "marketing_agent", "agent"])),
    db: Session = Depends(get_db)
):
    """Force unlock a visit with WebSocket broadcast"""

    visit = db.query(DBHomeVisit).filter(DBHomeVisit.id == visit_id).first()
    if not visit:
        raise HTTPException(status_code=404, detail="Visit not found")

    # Check permission
    if current_user.role.value != 'admin' and visit.locked_by_agent_id != current_user.id:
        raise HTTPException(
            status_code=403, 
            detail="Only admin or the locking agent can unlock this visit"
        )

    # Store old values for audit
    old_status = visit.agent_status
    old_locked_by = visit.locked_by_agent_id
    old_locked_at = visit.locked_at
    agent_full_name = f"{current_user.first_name} {current_user.last_name}"
    unlocking_role = "Admin" if current_user.role.value == 'admin' else "Agent"

    # Get the locking agent's name for audit
    locking_agent_name = "Unknown"
    if old_locked_by:
        locking_agent = db.query(User).filter(User.id == old_locked_by).first()
        if locking_agent:
            locking_agent_name = f"{locking_agent.first_name} {locking_agent.last_name}"

    # Unlock the visit
    visit.agent_status = 'Available'
    visit.locked_by_agent_id = None
    visit.locked_at = None
    db.commit()

    # Prepare audit details
    audit_details = {
        "action": "VISIT_UNLOCK",
        "visit_id": visit_id,
        "patient_name": visit.patient_name,
        "unlocked_by_id": current_user.id,
        "unlocked_by_name": agent_full_name,
        "unlocked_by_role": unlocking_role,
        "was_locked_by": old_locked_by,
        "was_locked_by_name": locking_agent_name,
        "was_locked_at": old_locked_at.isoformat() if old_locked_at else None,
        "previous_status": old_status,
        "timestamp": datetime.utcnow().isoformat(),
        "endpoint": req.url.path if req else None,
        "method": req.method if req else None,
        "user_agent": req.headers.get("user-agent", "")[:200] if req else None
    }

    # Create description
    if current_user.role.value == 'admin':
        description = f"Admin {agent_full_name} force unlocked visit for patient {visit.patient_name} (previously locked by {locking_agent_name})"
    else:
        description = f"Agent {agent_full_name} unlocked their own visit for patient {visit.patient_name}"

    # Log the action
    AuditLogger.log(
        db=db,
        user_id=current_user.id,
        username=current_user.username,
        user_role=current_user.role.value.capitalize(),
        action="VISIT_UNLOCK",
        entity_type="VISIT",
        entity_id=visit_id,
        entity_name=visit.patient_name,
        old_value={"status": old_status, "locked_by": old_locked_by, "locked_by_name": locking_agent_name},
        new_value={"status": "Available", "locked_by": None},
        details=description,
        changes=[{
            "field": "agent_status",
            "before": "Locked",
            "after": "Available"
        }, {
            "field": "locked_by",
            "before": locking_agent_name,
            "after": "None"
        }],
        metadata=audit_details,
        request=req,
        severity=AuditSeverity.INFO,
        ip_address=req.client.host if req else None
    )

    # BROADCAST UNLOCK TO ALL OTHER USERS VIA WEBSOCKET
    await broadcast_visit_unlock_event(visit_id, current_user.id)

    try:
        await manager.broadcast_visit_unlock(
            visit_id=visit_id,
            unlocked_by_id=current_user.id
        )
    except Exception as e:
        logger.error(f"WebSocket broadcast error: {e}")

    return VisitActionResponse(
        success=True,
        message="Visit unlocked successfully",
        visit=None
    )


@router.post("/bulk-update", response_model=dict)
async def bulk_update_visits(
    payload: BulkUpdateRequest,
    req: Request,
    # This endpoint was documented "Admin only" but was open to every
    # role, so any agent could bulk-rewrite the status of arbitrary
    # visits -- including records another agent had locked. The guard now
    # matches the documented (and intended) behaviour.
    current_user: User = Depends(role_required(["admin"])),
    db: Session = Depends(get_db)
):
    """Bulk update multiple visits (Admin only)"""

    visit_ids = payload.visit_ids
    update_data = payload.update_data

    agent_full_name = f"{current_user.first_name} {current_user.last_name}"
    updated_count = 0
    failed_ids = []

    for visit_id in visit_ids:
        visit = db.query(DBHomeVisit).filter(DBHomeVisit.id == visit_id).first()
        if not visit:
            failed_ids.append(visit_id)
            continue

        old_status = visit.patient_status
        old_remarks = visit.remarks
        old_completed_by = visit.completed_by_agent_id

        visit.patient_status = update_data.patient_status
        if update_data.remarks:
            visit.remarks = update_data.remarks

        # Track completion if status is Completed
        if update_data.patient_status == "Completed":
            visit.completed_by_agent_id = current_user.id
            visit.completed_at = datetime.utcnow()
        elif old_status == "Completed":
            visit.completed_by_agent_id = None
            visit.completed_at = None

        # Release any locks
        was_locked = False
        if visit.agent_status == 'Ongoing':
            visit.agent_status = 'Available'
            visit.locked_by_agent_id = None
            visit.locked_at = None
            was_locked = True

        updated_count += 1

        # Prepare visit data for broadcast
        visit_data = {
            "id": visit.id,
            "patient_name": visit.patient_name,
            "patient_status": update_data.patient_status,
            "agent_status": visit.agent_status,
            "remarks": update_data.remarks,
            "completed_by_agent_id": visit.completed_by_agent_id,
            "completed_by_agent_name": agent_full_name if visit.completed_by_agent_id else None
        }

        # Log each update individually
        AuditLogger.log(
            db=db,
            user_id=current_user.id,
            username=current_user.username,
            user_role=current_user.role.value.capitalize(),
            action="VISIT_BULK_UPDATE",
            entity_type="VISIT",
            entity_id=visit_id,
            entity_name=visit.patient_name,
            old_value={"status": old_status, "remarks": old_remarks, "completed_by": old_completed_by},
            new_value={"status": update_data.patient_status, "remarks": update_data.remarks},
            details=f"Admin {agent_full_name} bulk updated visit for patient {visit.patient_name} to status '{update_data.patient_status}'",
            changes=[{
                "field": "patient_status",
                "before": old_status,
                "after": update_data.patient_status
            }] if old_status != update_data.patient_status else [],
            metadata={
                "bulk_update": True,
                "total_in_batch": len(visit_ids),
                "batch_position": updated_count
            },
            request=req,
            severity=AuditSeverity.INFO,
            ip_address=req.client.host if req else None
        )

        # Broadcast each update via WebSocket
        await broadcast_visit_update_event(visit_id, current_user.id, update_data.patient_status, visit_data)
        if was_locked:
            await broadcast_visit_unlock_event(visit_id, current_user.id)

        try:
            await manager.broadcast_visit_update(
                visit_id=visit_id,
                updated_by_id=current_user.id,
                new_status=update_data.patient_status
            )
            if was_locked:
                await manager.broadcast_visit_unlock(
                    visit_id=visit_id,
                    unlocked_by_id=current_user.id
                )
        except Exception as e:
            logger.error(f"WebSocket broadcast error for {visit_id}: {e}")

    db.commit()

    # Log the bulk operation itself
    AuditLogger.log(
        db=db,
        user_id=current_user.id,
        username=current_user.username,
        user_role=current_user.role.value.capitalize(),
        action="VISIT_BULK_UPDATE",
        entity_type="BATCH",
        details=f"Admin {agent_full_name} performed bulk update on {updated_count} visits. Status: {update_data.patient_status}",
        metadata={
            "total_processed": len(visit_ids),
            "successful": updated_count,
            "failed": failed_ids,
            "new_status": update_data.patient_status,
            "has_remarks": bool(update_data.remarks)
        },
        request=req,
        severity=AuditSeverity.INFO,
        ip_address=req.client.host if req else None
    )

    return {
        "success": True,
        "message": f"Updated {updated_count} visits",
        "updated_count": updated_count,
        "failed_ids": failed_ids
    }


@router.get("/completed-by-agent")
async def get_visits_completed_by_agent(
    agent_id: Optional[int] = None,
    days: int = Query(30, ge=1, le=365),
    current_user: User = Depends(role_required(["admin", "marketing_agent","agent"])),
    db: Session = Depends(get_db)
):
    """Get visits completed by a specific agent or all agents"""
    start_date = datetime.utcnow() - timedelta(days=days)

    query = db.query(DBHomeVisit).filter(
        DBHomeVisit.completed_by_agent_id.isnot(None),
        DBHomeVisit.completed_at >= start_date,
        DBHomeVisit.patient_status == "Completed"
    )

    if agent_id:
        query = query.filter(DBHomeVisit.completed_by_agent_id == agent_id)

    visits = query.order_by(DBHomeVisit.completed_at.desc()).all()

    completed_agent_ids = {v.completed_by_agent_id for v in visits if v.completed_by_agent_id}
    completed_agent_names = {
        row[0]: f"{row[1]} {row[2]}"
        for row in db.query(User.id, User.first_name, User.last_name)
        .filter(User.id.in_(completed_agent_ids)).all()
    } if completed_agent_ids else {}

    result = [
        {
            "id": visit.id,
            "patient_name": visit.patient_name,
            "completed_by_agent_id": visit.completed_by_agent_id,
            "completed_by_agent_name": completed_agent_names.get(
                visit.completed_by_agent_id, "Unknown"
            ),
            "completed_at": visit.completed_at.isoformat() if visit.completed_at else None,
            "remarks": visit.remarks,
        }
        for visit in visits
    ]

    return {
        "total": len(result),
        "agent_id": agent_id,
        "period_days": days,
        "visits": result
    }


# ==================== WEBSOCKET STATUS ENDPOINT ====================

@router.get("/websocket-status")
async def check_websocket_status(
    current_user: User = Depends(role_required(["admin", "marketing_agent", "agent"])),
):
    """Check WebSocket server connection status"""
    try:
        async with httpx.AsyncClient(timeout=2.0) as client:
            response = await client.get(f"{WEBSOCKET_SERVER_URL}/health")
            if response.status_code == 200:
                return {
                    "connected": True,
                    "url": WEBSOCKET_SERVER_URL,
                    "message": "WebSocket server is running"
                }
            else:
                return {
                    "connected": False,
                    "url": WEBSOCKET_SERVER_URL,
                    "message": f"WebSocket server returned status {response.status_code}"
                }
    except Exception as e:
        logger.warning(f"WebSocket status check failed: {e}")
        return {
            "connected": False,
            "url": WEBSOCKET_SERVER_URL,
            "message": "WebSocket server is unreachable"
        }


# ==================== CATCH-ALL ROUTE (MUST STAY LAST) ====================
#
# "/{visit_id}" matches ANY single path segment, so FastAPI -- which
# resolves routes in registration order -- would shadow every literal
# single-segment route declared after it. It previously sat near the top
# of this module and swallowed GET /api/visits/completed-by-agent and
# GET /api/visits/websocket-status, which returned 404 "Visit not found"
# instead of ever reaching their handlers. Keep this declaration last and
# add new literal routes ABOVE it.

@router.get("/{visit_id}", response_model=VisitResponse)
async def get_visit_by_id(
    visit_id: Annotated[str, Path(min_length=1, max_length=VISIT_ID_MAX)],
    req: Request = None,
    current_user: User = Depends(role_required(["admin", "marketing_agent", "agent"])),
    db: Session = Depends(get_db)
):
    """Get a specific visit by ID"""
    visit = db.query(DBHomeVisit).filter(DBHomeVisit.id == visit_id).first()
    if not visit:
        raise HTTPException(status_code=404, detail="Visit not found")

    agent_names = _agent_names_for(db, [visit])
    return VisitResponse(**_serialize_visit(visit, agent_names))
