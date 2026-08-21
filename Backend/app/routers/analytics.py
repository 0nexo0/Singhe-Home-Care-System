# backend/app/routers/analytics.py - UPDATED WITH NEW FIELDS

from fastapi import APIRouter, Depends, HTTPException, Query, BackgroundTasks
from sqlalchemy.orm import Session
from sqlalchemy import func, and_, extract, desc, case as sql_case, or_
from datetime import datetime, timedelta
from typing import List, Optional, Dict, Any
from pydantic import BaseModel
from collections import defaultdict
import httpx
import asyncio
import logging
import json

from app.database import get_db, DBHomeVisit, User, AuditLog, UserRole
from app.auth import role_required
from app.utils.audit_logger import AuditLogger, AuditActions, AuditSeverity
from app.config import settings
import os

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/analytics", tags=["Analytics"])

# SQLAlchemy's Enum(UserRole) column persists the enum MEMBER NAME
# ('AGENT', 'MARKETING_AGENT'), not its value ('agent', 'marketing_agent').
# These filters used to pass the lowercase value strings; because Enum
# defaults to validate_strings=False, SQLAlchemy forwarded them to the
# database verbatim instead of raising, and they only matched because
# MySQL's utf8mb4_general_ci collation compares case-insensitively.
# That makes the behaviour an accident of the current collation: the same
# code returns zero agents on a *_bin / *_cs collation, on SQLite, or on
# Postgres. Filtering with the enum members is collation-independent.
AGENT_ROLES = [UserRole.AGENT, UserRole.MARKETING_AGENT]

# WebSocket Server Configuration
WEBSOCKET_SERVER_URL = os.getenv("WEBSOCKET_SERVER_URL", "http://localhost:8001")

# ==================== RESPONSE MODELS ====================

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
    daily_breakdown: List[Dict[str, Any]]
    status_breakdown: Dict[str, int]
    hourly_activity: List[Dict[str, Any]]


class AnalyticsSummary(BaseModel):
    total_visits: int
    completion_rate: float
    pending_rate: float
    avg_daily_visits: float
    most_active_city: str
    most_common_practitioner: str
    busy_hour: int
    total_agents_active: int
    

# Pydantic model for export request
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


# ==================== WEBSOCKET BROADCAST HELPERS ====================

async def broadcast_analytics_update(metrics: dict, exclude_user_id: int = None):
    """Broadcast real-time analytics updates to all connected WebSocket clients"""
    try:
        async with httpx.AsyncClient(timeout=2.0) as client:
            response = await client.post(
                f"{WEBSOCKET_SERVER_URL}/broadcast/analytics",
                json={"metrics": metrics, "exclude_user_id": exclude_user_id},
                headers={"X-Internal-Secret": settings.INTERNAL_SERVICE_SECRET}
            )
            if response.status_code == 200:
                logger.debug(f"✅ Broadcasted analytics update to WebSocket server")
            else:
                logger.warning(f"Analytics broadcast returned status {response.status_code}")
    except httpx.ConnectError:
        logger.debug(f"WebSocket server not available at {WEBSOCKET_SERVER_URL}")
    except Exception as e:
        logger.error(f"Failed to broadcast analytics update: {e}")


# ==================== SHARED ADVANCED-FILTER HELPERS ====================
#
# Every dashboard endpoint below accepts the same three optional filters:
#   start_date / end_date  -- explicit date range (YYYY-MM-DD or ISO datetime)
#   agent_id                -- restrict to visits touched by one agent
#   city                    -- restrict to one patient_address_city
#
# `days` is kept on every endpoint for backwards compatibility (existing
# frontend calls / bookmarked links keep working); an explicit start_date or
# end_date simply takes priority over it.

def resolve_date_range(days: Optional[int], start_date: Optional[str], end_date: Optional[str]):
    """
    Turn either an explicit start_date/end_date pair or a legacy rolling
    `days` window into a concrete (start_dt, end_dt) pair. end_dt is made
    inclusive of the whole day when only a date (no time) was supplied.
    """
    def _parse(value: str, end_of_day: bool = False) -> datetime:
        value = value.strip()
        try:
            dt = datetime.fromisoformat(value)
        except ValueError:
            dt = datetime.strptime(value[:10], "%Y-%m-%d")
        if end_of_day and len(value) <= 10:
            dt = dt.replace(hour=23, minute=59, second=59)
        return dt

    if start_date or end_date:
        start_dt = _parse(start_date) if start_date else datetime(2000, 1, 1)
        end_dt = _parse(end_date, end_of_day=True) if end_date else datetime.utcnow()
        return start_dt, end_dt

    window = days if days else 30
    return datetime.utcnow() - timedelta(days=window), datetime.utcnow()


def apply_agent_filter(query, agent_id: Optional[int], fields):
    """OR the agent id across whichever agent-role columns are relevant to a query."""
    if not agent_id:
        return query
    return query.filter(or_(*[field == agent_id for field in fields]))


def apply_city_filter(query, city: Optional[str]):
    """Restrict to a single patient_address_city, ignoring the 'All' sentinel."""
    if not city or city == "All":
        return query
    return query.filter(DBHomeVisit.patient_address_city == city)


def visit_touches_agent(agent_id: int):
    """Boolean condition: did this agent lock, complete, or get assigned this visit?"""
    return or_(
        DBHomeVisit.locked_by_agent_id == agent_id,
        DBHomeVisit.completed_by_agent_id == agent_id,
        DBHomeVisit.assigned_to_agent_id == agent_id,
    )


# ==================== FILTER OPTIONS (for dropdowns) ====================

@router.get("/filter-options")
async def get_filter_options(
    current_user: User = Depends(role_required(["admin", "marketing_agent", "agent"])),
    db: Session = Depends(get_db)
):
    """
    Data needed to populate the Analytics advanced-filter bar: the list of
    agents to filter by, and the distinct patient cities on record.
    """
    agents = db.query(User).filter(
        User.role.in_(AGENT_ROLES)
    ).order_by(User.first_name).all()

    cities = db.query(DBHomeVisit.patient_address_city).filter(
        DBHomeVisit.patient_address_city.isnot(None),
        DBHomeVisit.patient_address_city != ''
    ).distinct().order_by(DBHomeVisit.patient_address_city).all()

    return {
        "agents": [
            {
                "agent_id": a.id,
                "agent_name": f"{a.first_name} {a.last_name}".strip() or a.username,
                "agent_role": a.role.value if hasattr(a.role, 'value') else str(a.role),
                "is_active": a.is_active,
            }
            for a in agents
        ],
        "cities": [c[0] for c in cities if c[0]],
    }


# ==================== AGENT-WISE ANALYTICS ENDPOINTS ====================

@router.get("/agents")
async def get_agents_performance(
    days: int = Query(30, ge=1, le=90),
    agent_id: Optional[int] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    city: Optional[str] = None,
    current_user: User = Depends(role_required(["admin", "marketing_agent", "agent"])),
    db: Session = Depends(get_db)
):
    """
    Get performance metrics for all agents using new fields:
    - completed_by_agent_id: tracks who completed the visit
    - assigned_to_agent_id: tracks who was assigned
    """
    start_date, end_date = resolve_date_range(days, start_date, end_date)

    # Get all agents
    query = db.query(User).filter(
        User.role.in_(AGENT_ROLES)
    )

    if agent_id:
        query = query.filter(User.id == agent_id)

    agents = query.all()

    if not agents:
        logger.warning("No agents found in the system")
        return []

    agent_ids = [a.id for a in agents]

    # ------------------------------------------------------------------
    # This endpoint used to run ~9 separate COUNT queries *per agent*, plus
    # a per-agent daily breakdown, hourly breakdown and last-active lookup
    # -- roughly 12N round trips for N agents. Everything below is instead
    # computed with a fixed number of GROUP BY queries keyed on the agent
    # id, so the cost no longer scales with the number of agents.
    # ------------------------------------------------------------------

    def _grouped_count(group_col, *filters):
        """COUNT(*) grouped by an agent column, as {agent_id: count}."""
        q = db.query(group_col, func.count(DBHomeVisit.id)).filter(
            group_col.in_(agent_ids), *filters
        )
        return {row[0]: row[1] for row in apply_city_filter(q, city).group_by(group_col).all()}

    assigned_counts = _grouped_count(
        DBHomeVisit.assigned_to_agent_id,
        DBHomeVisit.created_at >= start_date,
        DBHomeVisit.created_at <= end_date,
    )
    locked_counts = _grouped_count(
        DBHomeVisit.locked_by_agent_id,
        DBHomeVisit.locked_at >= start_date,
        DBHomeVisit.locked_at <= end_date,
    )
    completed_counts = _grouped_count(
        DBHomeVisit.completed_by_agent_id,
        DBHomeVisit.completed_at >= start_date,
        DBHomeVisit.completed_at <= end_date,
        DBHomeVisit.patient_status == 'Completed',
    )
    ongoing_counts = {
        row[0]: row[1]
        for row in db.query(
            DBHomeVisit.locked_by_agent_id, func.count(DBHomeVisit.id)
        ).filter(
            DBHomeVisit.locked_by_agent_id.in_(agent_ids),
            DBHomeVisit.agent_status == 'Ongoing',
        ).group_by(DBHomeVisit.locked_by_agent_id).all()
    }

    # Pending / Unreachable / Line Busy share the same shape, so they come
    # back from one query grouped by (assigned, locked, status) instead of
    # three separate per-agent queries.
    open_status_rows = apply_city_filter(db.query(
        DBHomeVisit.assigned_to_agent_id,
        DBHomeVisit.locked_by_agent_id,
        DBHomeVisit.patient_status,
        func.count(DBHomeVisit.id),
    ).filter(
        or_(
            DBHomeVisit.assigned_to_agent_id.in_(agent_ids),
            DBHomeVisit.locked_by_agent_id.in_(agent_ids),
        ),
        DBHomeVisit.patient_status.in_(['Pending Followup', 'Unreachable', 'Line Busy']),
        DBHomeVisit.created_at >= start_date,
        DBHomeVisit.created_at <= end_date,
    ), city).group_by(
        DBHomeVisit.assigned_to_agent_id,
        DBHomeVisit.locked_by_agent_id,
        DBHomeVisit.patient_status,
    ).all()

    # A visit counts for an agent if it is assigned to them OR locked by
    # them (matching the original OR filter), but must only be counted once
    # when both columns point at the same agent.
    agent_id_set = set(agent_ids)
    status_counts = defaultdict(lambda: defaultdict(int))
    for assigned_to, locked_by, patient_status, count in open_status_rows:
        for owner in {assigned_to, locked_by} - {None}:
            if owner in agent_id_set:
                status_counts[owner][patient_status] += count

    # Last activity per agent, in one MAX() query rather than one
    # ORDER BY ... LIMIT 1 per agent.
    last_locked = {
        row[0]: row[1]
        for row in db.query(
            DBHomeVisit.locked_by_agent_id, func.max(DBHomeVisit.locked_at)
        ).filter(
            DBHomeVisit.locked_by_agent_id.in_(agent_ids)
        ).group_by(DBHomeVisit.locked_by_agent_id).all()
    }

    daily_rows = apply_city_filter(db.query(
        DBHomeVisit.completed_by_agent_id,
        func.date(DBHomeVisit.completed_at).label('date'),
        func.count(DBHomeVisit.id).label('count'),
    ).filter(
        DBHomeVisit.completed_by_agent_id.in_(agent_ids),
        DBHomeVisit.completed_at >= start_date,
        DBHomeVisit.completed_at <= end_date,
        DBHomeVisit.patient_status == 'Completed',
    ), city).group_by(
        DBHomeVisit.completed_by_agent_id, func.date(DBHomeVisit.completed_at)
    ).all()

    daily_by_agent = defaultdict(list)
    for owner, date_value, count in daily_rows:
        daily_by_agent[owner].append({
            "date": date_value.strftime("%Y-%m-%d") if hasattr(date_value, 'strftime') else str(date_value or ""),
            "completed": count or 0,
        })

    hourly_rows = apply_city_filter(db.query(
        DBHomeVisit.completed_by_agent_id,
        extract('hour', DBHomeVisit.completed_at).label('hour'),
        func.count(DBHomeVisit.id).label('count'),
    ).filter(
        DBHomeVisit.completed_by_agent_id.in_(agent_ids),
        DBHomeVisit.completed_at >= start_date,
        DBHomeVisit.completed_at <= end_date,
    ), city).group_by(
        DBHomeVisit.completed_by_agent_id, extract('hour', DBHomeVisit.completed_at)
    ).all()

    hourly_by_agent = defaultdict(dict)
    for owner, hour, count in hourly_rows:
        if hour is not None:
            hourly_by_agent[owner][int(hour)] = count

    result = []

    for agent in agents:
        assigned_calls = assigned_counts.get(agent.id, 0)
        locked_calls = locked_counts.get(agent.id, 0)
        # Total calls = max of assigned and locked (since they overlap)
        total_calls = max(assigned_calls, locked_calls)

        completed_calls = completed_counts.get(agent.id, 0)
        pending_calls = status_counts[agent.id].get('Pending Followup', 0)
        unreachable_calls = status_counts[agent.id].get('Unreachable', 0)
        line_busy_calls = status_counts[agent.id].get('Line Busy', 0)

        completion_rate = round((completed_calls / total_calls * 100) if total_calls > 0 else 0, 2)

        ongoing_calls = ongoing_counts.get(agent.id, 0)
        agent_status = "online" if ongoing_calls > 0 else "idle"

        last_active = last_locked.get(agent.id) or agent.last_login

        agent_hours = hourly_by_agent.get(agent.id, {})
        hourly_activity = [
            {"hour": hour, "label": f"{hour}:00", "count": agent_hours.get(hour, 0)}
            for hour in range(24)
        ]

        result.append({
            "agent_id": agent.id,
            "agent_name": f"{agent.first_name} {agent.last_name}".strip() or agent.username,
            "agent_role": agent.role.value if hasattr(agent.role, 'value') else str(agent.role),
            "total_calls": total_calls,
            "completed_calls": completed_calls,
            "pending_calls": pending_calls,
            "unreachable_calls": unreachable_calls,
            "line_busy_calls": line_busy_calls,
            "completion_rate": completion_rate,
            "avg_call_duration": None,
            "total_call_time": None,
            "last_active": last_active,
            "daily_breakdown": sorted(daily_by_agent.get(agent.id, []), key=lambda d: d["date"]),
            "status_breakdown": {
                "completed": completed_calls,
                "pending": pending_calls,
                "unreachable": unreachable_calls,
                "line_busy": line_busy_calls,
                "assigned": assigned_calls,
                "locked": locked_calls,
            },
            "hourly_activity": hourly_activity,
            "agent_status": agent_status,
            "ongoing_calls": ongoing_calls,
            "assigned_calls": assigned_calls,
            "locked_calls": locked_calls,
        })

    # Sort by completion rate
    result.sort(key=lambda x: x['completion_rate'], reverse=True)
    
    logger.info(f"Returning {len(result)} agent performance records")
    return result


@router.get("/agents/summary")
async def get_agents_summary(
    days: int = Query(7, ge=1, le=30),
    agent_id: Optional[int] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    city: Optional[str] = None,
    current_user: User = Depends(role_required(["admin", "marketing_agent", "agent"])),
    db: Session = Depends(get_db)
):
    """
    Get summary of all agents' performance using new fields:
    - completed_by_agent_id: tracks who completed the visit
    """
    start_date, end_date = resolve_date_range(days, start_date, end_date)
    
    # ===== 1. GET ALL AGENTS FROM USERS TABLE =====
    agents_query = db.query(User).filter(
        User.role.in_(AGENT_ROLES)
    )
    if agent_id:
        agents_query = agents_query.filter(User.id == agent_id)
    agents = agents_query.all()
    
    total_agents = len(agents)
    agent_ids = [a.id for a in agents]
    
    # ===== 2. COUNT ACTIVE AGENTS =====
    # Active agents are those who have at least one locked visit or completed visit
    active_agents_from_locks = apply_city_filter(db.query(
        func.count(func.distinct(DBHomeVisit.locked_by_agent_id))
    ).filter(
        DBHomeVisit.locked_by_agent_id.in_(agent_ids),
        DBHomeVisit.locked_at >= start_date,
        DBHomeVisit.locked_at <= end_date
    ), city).scalar() or 0
    
    active_agents_from_completed = apply_city_filter(db.query(
        func.count(func.distinct(DBHomeVisit.completed_by_agent_id))
    ).filter(
        DBHomeVisit.completed_by_agent_id.in_(agent_ids),
        DBHomeVisit.completed_at >= start_date,
        DBHomeVisit.completed_at <= end_date
    ), city).scalar() or 0
    
    active_agents = max(active_agents_from_locks, active_agents_from_completed)
    
    # ===== 3. COUNT TOTAL CALLS =====
    # Total calls = visits that were locked by an agent
    total_calls = apply_city_filter(db.query(func.count(DBHomeVisit.id)).filter(
        DBHomeVisit.locked_by_agent_id.in_(agent_ids) if agent_id else DBHomeVisit.locked_by_agent_id.isnot(None),
        DBHomeVisit.locked_at >= start_date,
        DBHomeVisit.locked_at <= end_date
    ), city).scalar() or 0
    
    # ===== 4. COUNT COMPLETED CALLS (using new field) =====
    completed_calls = apply_city_filter(db.query(func.count(DBHomeVisit.id)).filter(
        DBHomeVisit.completed_by_agent_id.in_(agent_ids) if agent_id else DBHomeVisit.completed_by_agent_id.isnot(None),
        DBHomeVisit.completed_at >= start_date,
        DBHomeVisit.completed_at <= end_date,
        DBHomeVisit.patient_status == 'Completed'
    ), city).scalar() or 0
    
    # ===== 5. COUNT PENDING CALLS =====
    pending_calls = apply_city_filter(db.query(func.count(DBHomeVisit.id)).filter(
        DBHomeVisit.locked_by_agent_id.in_(agent_ids) if agent_id else DBHomeVisit.locked_by_agent_id.isnot(None),
        DBHomeVisit.patient_status == 'Pending Followup',
        DBHomeVisit.locked_at >= start_date,
        DBHomeVisit.locked_at <= end_date
    ), city).scalar() or 0
    
    # ===== 6. COUNT UNREACHABLE CALLS =====
    unreachable_calls = apply_city_filter(db.query(func.count(DBHomeVisit.id)).filter(
        DBHomeVisit.locked_by_agent_id.in_(agent_ids) if agent_id else DBHomeVisit.locked_by_agent_id.isnot(None),
        DBHomeVisit.patient_status == 'Unreachable',
        DBHomeVisit.locked_at >= start_date,
        DBHomeVisit.locked_at <= end_date
    ), city).scalar() or 0
    
    # ===== 7. COUNT LINE BUSY CALLS =====
    line_busy_calls = apply_city_filter(db.query(func.count(DBHomeVisit.id)).filter(
        DBHomeVisit.locked_by_agent_id.in_(agent_ids) if agent_id else DBHomeVisit.locked_by_agent_id.isnot(None),
        DBHomeVisit.patient_status == 'Line Busy',
        DBHomeVisit.locked_at >= start_date,
        DBHomeVisit.locked_at <= end_date
    ), city).scalar() or 0
    
    # ===== 8. CALCULATE COMPLETION RATE =====
    overall_completion_rate = round((completed_calls / total_calls * 100) if total_calls > 0 else 0, 2)
    
    # ===== 9. GET INDIVIDUAL AGENT STATS =====
    # One grouped query per metric rather than three per agent.
    agent_totals = defaultdict(int)
    if agent_ids:
        totals_rows = apply_city_filter(db.query(
            DBHomeVisit.locked_by_agent_id,
            DBHomeVisit.assigned_to_agent_id,
            func.count(DBHomeVisit.id),
        ).filter(
            or_(
                DBHomeVisit.locked_by_agent_id.in_(agent_ids),
                DBHomeVisit.assigned_to_agent_id.in_(agent_ids),
            ),
            DBHomeVisit.created_at >= start_date,
            DBHomeVisit.created_at <= end_date,
        ), city).group_by(
            DBHomeVisit.locked_by_agent_id, DBHomeVisit.assigned_to_agent_id
        ).all()

        # Mirrors the original OR filter, without double-counting a visit
        # whose locked_by and assigned_to are the same agent.
        agent_id_set = set(agent_ids)
        for locked_by, assigned_to, count in totals_rows:
            for owner in {locked_by, assigned_to} - {None}:
                if owner in agent_id_set:
                    agent_totals[owner] += count

    agent_completed_counts = {
        row[0]: row[1]
        for row in apply_city_filter(db.query(
            DBHomeVisit.completed_by_agent_id, func.count(DBHomeVisit.id)
        ).filter(
            DBHomeVisit.completed_by_agent_id.in_(agent_ids),
            DBHomeVisit.completed_at >= start_date,
            DBHomeVisit.completed_at <= end_date,
            DBHomeVisit.patient_status == 'Completed',
        ), city).group_by(DBHomeVisit.completed_by_agent_id).all()
    }

    agent_ongoing_counts = {
        row[0]: row[1]
        for row in db.query(
            DBHomeVisit.locked_by_agent_id, func.count(DBHomeVisit.id)
        ).filter(
            DBHomeVisit.locked_by_agent_id.in_(agent_ids),
            DBHomeVisit.agent_status == 'Ongoing',
        ).group_by(DBHomeVisit.locked_by_agent_id).all()
    }

    agent_stats = []
    for agent in agents:
        agent_total_calls = agent_totals.get(agent.id, 0)
        agent_completed = agent_completed_counts.get(agent.id, 0)
        ongoing_calls = agent_ongoing_counts.get(agent.id, 0)

        agent_stats.append({
            "agent_id": agent.id,
            "agent_name": f"{agent.first_name} {agent.last_name}".strip() or agent.username,
            "agent_role": agent.role.value if hasattr(agent.role, 'value') else str(agent.role),
            "is_active": agent.is_active,
            "total_calls": agent_total_calls,
            "completed_calls": agent_completed,
            "completion_rate": round((agent_completed / agent_total_calls * 100) if agent_total_calls > 0 else 0, 2),
            "ongoing_calls": ongoing_calls,
            "status": "online" if ongoing_calls > 0 else "idle"
        })

    # Sort agents by completion rate
    agent_stats.sort(key=lambda x: x['completion_rate'], reverse=True)
    
    return {
        "total_agents": total_agents,
        "active_agents": active_agents,
        "total_calls": total_calls,
        "completed_calls": completed_calls,
        "pending_calls": pending_calls,
        "unreachable_calls": unreachable_calls,
        "line_busy_calls": line_busy_calls,
        "overall_completion_rate": overall_completion_rate,
        "agent_stats": agent_stats,
        "period_days": days,
        "filters_applied": {
            "start_date": start_date.isoformat(),
            "end_date": end_date.isoformat(),
            "agent_id": agent_id,
            "city": city
        },
        "timestamp": datetime.utcnow().isoformat()
    }


@router.get("/agents/completion-stats")
async def get_agent_completion_stats(
    days: int = Query(30, ge=1, le=90),
    current_user: User = Depends(role_required(["admin", "marketing_agent", "agent"])),
    db: Session = Depends(get_db)
):
    """
    Get detailed completion statistics per agent using completed_by_agent_id
    """
    start_date = datetime.utcnow() - timedelta(days=days)

    # Get all agents
    agents = db.query(User).filter(
        User.role.in_(AGENT_ROLES)
    ).all()

    if not agents:
        return {
            "period_days": days,
            "agents": [],
            "timestamp": datetime.utcnow().isoformat(),
        }

    agent_ids = [a.id for a in agents]

    # Four GROUP BY queries instead of four queries per agent. The old
    # version also loaded every completed visit row just to call len() on
    # the list, and then read completed_visits[0] as "last completed" from
    # an *unordered* query -- so that field was an arbitrary row, not the
    # most recent one. MAX(completed_at) is both correct and cheap.
    completed_rows = db.query(
        DBHomeVisit.completed_by_agent_id,
        func.count(DBHomeVisit.id),
        func.max(DBHomeVisit.completed_at),
    ).filter(
        DBHomeVisit.completed_by_agent_id.in_(agent_ids),
        DBHomeVisit.completed_at >= start_date,
        DBHomeVisit.patient_status == 'Completed',
    ).group_by(DBHomeVisit.completed_by_agent_id).all()

    completed_totals = {row[0]: row[1] for row in completed_rows}
    last_completed_at = {row[0]: row[2] for row in completed_rows}

    daily_rows = db.query(
        DBHomeVisit.completed_by_agent_id,
        func.date(DBHomeVisit.completed_at).label('date'),
        func.count(DBHomeVisit.id).label('count'),
    ).filter(
        DBHomeVisit.completed_by_agent_id.in_(agent_ids),
        DBHomeVisit.completed_at >= start_date,
    ).group_by(
        DBHomeVisit.completed_by_agent_id, func.date(DBHomeVisit.completed_at)
    ).all()

    daily_by_agent = defaultdict(list)
    for owner, date_value, count in daily_rows:
        daily_by_agent[owner].append({
            "date": date_value.strftime("%Y-%m-%d") if hasattr(date_value, 'strftime') else str(date_value or ""),
            "completed": count or 0,
        })

    assigned_totals = {
        row[0]: row[1]
        for row in db.query(
            DBHomeVisit.assigned_to_agent_id, func.count(DBHomeVisit.id)
        ).filter(
            DBHomeVisit.assigned_to_agent_id.in_(agent_ids),
            DBHomeVisit.created_at >= start_date,
        ).group_by(DBHomeVisit.assigned_to_agent_id).all()
    }

    result = []

    for agent in agents:
        total_completed = completed_totals.get(agent.id, 0)
        assigned_calls = assigned_totals.get(agent.id, 0)

        result.append({
            "agent_id": agent.id,
            "agent_name": f"{agent.first_name} {agent.last_name}".strip() or agent.username,
            "total_completed": total_completed,
            "daily_completion": sorted(daily_by_agent.get(agent.id, []), key=lambda d: d["date"]),
            "total_assigned": assigned_calls,
            "completion_rate": round((total_completed / assigned_calls * 100) if assigned_calls > 0 else 0, 2),
            "last_completed": last_completed_at.get(agent.id),
        })

    # Sort by completion rate
    result.sort(key=lambda x: x['completion_rate'], reverse=True)
    
    return {
        "period_days": days,
        "agents": result,
        "timestamp": datetime.utcnow().isoformat()
    }


@router.get("/agents/leaderboard")
async def get_agent_leaderboard(
    days: int = Query(30, ge=1, le=90),
    metric: str = Query("completion_rate", description="Metric to sort by: completion_rate, total_calls, completed_calls"),
    limit: int = Query(10, ge=1, le=50),
    agent_id: Optional[int] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    city: Optional[str] = None,
    current_user: User = Depends(role_required(["admin", "marketing_agent", "agent"])),
    db: Session = Depends(get_db)
):
    """
    Get agent leaderboard using new fields:
    - completed_by_agent_id for completed calls
    - locked_by_agent_id for total calls
    """
    start_date, end_date = resolve_date_range(days, start_date, end_date)
    
    valid_metrics = ["completion_rate", "total_calls", "completed_calls"]
    if metric not in valid_metrics:
        metric = "completion_rate"
    
    agents_query = db.query(User).filter(
        User.is_active == True,
        User.role.in_(AGENT_ROLES)
    )
    if agent_id:
        agents_query = agents_query.filter(User.id == agent_id)
    agents = agents_query.all()
    
    agent_ids = [a.id for a in agents]

    # Two grouped queries instead of two per agent.
    locked_counts = {
        row[0]: row[1]
        for row in apply_city_filter(db.query(
            DBHomeVisit.locked_by_agent_id, func.count(DBHomeVisit.id)
        ).filter(
            DBHomeVisit.locked_by_agent_id.in_(agent_ids),
            DBHomeVisit.locked_at >= start_date,
            DBHomeVisit.locked_at <= end_date,
        ), city).group_by(DBHomeVisit.locked_by_agent_id).all()
    }
    completed_counts = {
        row[0]: row[1]
        for row in apply_city_filter(db.query(
            DBHomeVisit.completed_by_agent_id, func.count(DBHomeVisit.id)
        ).filter(
            DBHomeVisit.completed_by_agent_id.in_(agent_ids),
            DBHomeVisit.completed_at >= start_date,
            DBHomeVisit.completed_at <= end_date,
            DBHomeVisit.patient_status == 'Completed',
        ), city).group_by(DBHomeVisit.completed_by_agent_id).all()
    }

    leaderboard = []

    for agent in agents:
        total_calls = locked_counts.get(agent.id, 0)
        completed_calls = completed_counts.get(agent.id, 0)

        completion_rate = round((completed_calls / total_calls * 100) if total_calls > 0 else 0, 2)

        leaderboard.append({
            "rank": 0,
            "agent_id": agent.id,
            "agent_name": f"{agent.first_name} {agent.last_name}".strip() or agent.username,
            "agent_role": agent.role.value if hasattr(agent.role, 'value') else str(agent.role),
            "total_calls": total_calls,
            "completed_calls": completed_calls,
            "completion_rate": completion_rate
        })

    if metric == "completion_rate":
        leaderboard.sort(key=lambda x: x['completion_rate'], reverse=True)
    elif metric == "total_calls":
        leaderboard.sort(key=lambda x: x['total_calls'], reverse=True)
    elif metric == "completed_calls":
        leaderboard.sort(key=lambda x: x['completed_calls'], reverse=True)
    
    for i, agent in enumerate(leaderboard[:limit], 1):
        agent['rank'] = i
    
    return {
        "metric": metric,
        "period_days": days,
        "leaderboard": leaderboard[:limit],
        "timestamp": datetime.utcnow().isoformat()
    }


@router.get("/agents/realtime-status")
async def get_agents_realtime_status(
    current_user: User = Depends(role_required(["admin", "marketing_agent", "agent"])),
    db: Session = Depends(get_db)
):
    """Get real-time status of all agents"""
    
    agents_with_calls = db.query(
        DBHomeVisit.locked_by_agent_id,
        func.count(DBHomeVisit.id).label('call_count')
    ).filter(
        DBHomeVisit.agent_status == 'Ongoing'
    ).group_by(DBHomeVisit.locked_by_agent_id).all()
    
    ongoing_agents = {a[0]: a[1] for a in agents_with_calls}
    
    agents = db.query(User).filter(
        User.is_active == True,
        User.role.in_(AGENT_ROLES)
    ).all()
    
    today_start = datetime.utcnow().replace(hour=0, minute=0, second=0, microsecond=0)
    agent_ids = [a.id for a in agents]

    # One grouped query rather than a COUNT per agent.
    today_completed_counts = {
        row[0]: row[1]
        for row in db.query(
            DBHomeVisit.completed_by_agent_id, func.count(DBHomeVisit.id)
        ).filter(
            DBHomeVisit.completed_by_agent_id.in_(agent_ids),
            DBHomeVisit.completed_at >= today_start,
            DBHomeVisit.patient_status == 'Completed',
        ).group_by(DBHomeVisit.completed_by_agent_id).all()
    }

    result = []
    for agent in agents:
        result.append({
            "agent_id": agent.id,
            "agent_name": f"{agent.first_name} {agent.last_name}".strip() or agent.username,
            "status": "online" if agent.id in ongoing_agents else "idle",
            "current_calls": ongoing_agents.get(agent.id, 0),
            "today_completed": today_completed_counts.get(agent.id, 0),
            "last_active": agent.last_login
        })

    return {
        "total_agents": len(result),
        "active_agents": len([a for a in result if a['status'] == 'online']),
        "agents": result,
        "timestamp": datetime.utcnow().isoformat()
    }


# ==================== KEEP EXISTING ENDPOINTS ====================

@router.get("/summary")
async def get_analytics_summary(
    days: int = Query(30, ge=1, le=365),
    agent_id: Optional[int] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    city: Optional[str] = None,
    current_user: User = Depends(role_required(["admin", "marketing_agent", "agent"])),
    db: Session = Depends(get_db)
):
    """Get overall analytics summary with agent info, scoped to the advanced filters."""
    start_dt, end_dt = resolve_date_range(days, start_date, end_date)

    base = db.query(func.count(DBHomeVisit.id)).filter(
        DBHomeVisit.metabase_created_time.isnot(None),
        DBHomeVisit.metabase_created_time >= start_dt,
        DBHomeVisit.metabase_created_time <= end_dt
    )
    base = apply_city_filter(base, city)
    base = apply_agent_filter(base, agent_id, [
        DBHomeVisit.locked_by_agent_id, DBHomeVisit.completed_by_agent_id, DBHomeVisit.assigned_to_agent_id
    ])
    total_visits = base.scalar() or 0
    
    # Use completed_by_agent_id for completed count, respecting the same filter window
    completed_q = db.query(func.count(DBHomeVisit.id)).filter(
        DBHomeVisit.patient_status == "Completed",
        DBHomeVisit.metabase_created_time >= start_dt,
        DBHomeVisit.metabase_created_time <= end_dt
    )
    completed_q = apply_city_filter(completed_q, city)
    completed_q = apply_agent_filter(completed_q, agent_id, [
        DBHomeVisit.locked_by_agent_id, DBHomeVisit.completed_by_agent_id, DBHomeVisit.assigned_to_agent_id
    ])
    completed = completed_q.scalar() or 0
    
    completion_rate = round((completed / total_visits * 100) if total_visits > 0 else 0, 2)
    
    pending_q = db.query(func.count(DBHomeVisit.id)).filter(
        DBHomeVisit.patient_status == "Pending Followup",
        DBHomeVisit.metabase_created_time >= start_dt,
        DBHomeVisit.metabase_created_time <= end_dt
    )
    pending_q = apply_city_filter(pending_q, city)
    pending_q = apply_agent_filter(pending_q, agent_id, [
        DBHomeVisit.locked_by_agent_id, DBHomeVisit.completed_by_agent_id, DBHomeVisit.assigned_to_agent_id
    ])
    pending = pending_q.scalar() or 0
    pending_rate = round((pending / total_visits * 100) if total_visits > 0 else 0, 2)
    
    span_days = max((end_dt - start_dt).days, 1)
    avg_daily = round(total_visits / span_days, 2) if span_days > 0 else 0
    
    city_q = db.query(
        DBHomeVisit.patient_address_city,
        func.count(DBHomeVisit.id).label('count')
    ).filter(
        DBHomeVisit.patient_address_city.isnot(None),
        DBHomeVisit.patient_address_city != '',
        DBHomeVisit.metabase_created_time >= start_dt,
        DBHomeVisit.metabase_created_time <= end_dt
    )
    city_q = apply_agent_filter(city_q, agent_id, [
        DBHomeVisit.locked_by_agent_id, DBHomeVisit.completed_by_agent_id, DBHomeVisit.assigned_to_agent_id
    ])
    if city and city != "All":
        # A single city is already selected -- it's trivially the "most active" one.
        most_active_city = city
    else:
        city_stats = city_q.group_by(DBHomeVisit.patient_address_city).order_by(
            func.count(DBHomeVisit.id).desc()
        ).first()
        most_active_city = city_stats[0] if city_stats else "N/A"
    
    practitioner_q = db.query(
        DBHomeVisit.requesting_practitioner_name,
        func.count(DBHomeVisit.id).label('count')
    ).filter(
        DBHomeVisit.requesting_practitioner_name.isnot(None),
        DBHomeVisit.metabase_created_time >= start_dt,
        DBHomeVisit.metabase_created_time <= end_dt
    )
    practitioner_q = apply_city_filter(practitioner_q, city)
    practitioner_q = apply_agent_filter(practitioner_q, agent_id, [
        DBHomeVisit.locked_by_agent_id, DBHomeVisit.completed_by_agent_id, DBHomeVisit.assigned_to_agent_id
    ])
    practitioner_stats = practitioner_q.group_by(DBHomeVisit.requesting_practitioner_name).order_by(
        func.count(DBHomeVisit.id).desc()
    ).first()
    
    most_common_practitioner = practitioner_stats[0] if practitioner_stats else "N/A"
    
    hour_q = db.query(
        extract('hour', DBHomeVisit.metabase_created_time).label('hour'),
        func.count(DBHomeVisit.id).label('count')
    ).filter(
        DBHomeVisit.metabase_created_time.isnot(None),
        DBHomeVisit.metabase_created_time >= start_dt,
        DBHomeVisit.metabase_created_time <= end_dt
    )
    hour_q = apply_city_filter(hour_q, city)
    hour_q = apply_agent_filter(hour_q, agent_id, [
        DBHomeVisit.locked_by_agent_id, DBHomeVisit.completed_by_agent_id, DBHomeVisit.assigned_to_agent_id
    ])
    hour_stats = hour_q.group_by('hour').order_by(func.count(DBHomeVisit.id).desc()).first()
    
    busy_hour = int(hour_stats[0]) if hour_stats else 0
    
    agents_active_q = db.query(User).filter(
        User.is_active == True,
        User.role.in_(AGENT_ROLES)
    )
    if agent_id:
        agents_active_q = agents_active_q.filter(User.id == agent_id)
    total_agents_active = agents_active_q.count()
    
    result = AnalyticsSummary(
        total_visits=total_visits,
        completion_rate=completion_rate,
        pending_rate=pending_rate,
        avg_daily_visits=avg_daily,
        most_active_city=most_active_city,
        most_common_practitioner=most_common_practitioner,
        busy_hour=busy_hour,
        total_agents_active=total_agents_active
    )
    
    return result


@router.get("/realtime")
async def get_realtime_stats(
    current_user: User = Depends(role_required(["admin", "marketing_agent", "agent"])),
    db: Session = Depends(get_db)
):
    """Get real-time statistics for dashboard with agent info"""
    one_hour_ago = datetime.utcnow() - timedelta(hours=1)
    
    new_in_last_hour = db.query(func.count(DBHomeVisit.id)).filter(
        DBHomeVisit.metabase_created_time >= one_hour_ago
    ).scalar() or 0
    
    # Use completed_by_agent_id for completed count
    completed_in_last_hour = db.query(func.count(DBHomeVisit.id)).filter(
        DBHomeVisit.patient_status == "Completed",
        DBHomeVisit.completed_at >= one_hour_ago
    ).scalar() or 0
    
    active_agents = db.query(User).filter(
        User.is_active == True,
        User.role.in_(AGENT_ROLES)
    ).count()
    
    ongoing_calls = db.query(func.count(DBHomeVisit.id)).filter(
        DBHomeVisit.agent_status == "Ongoing"
    ).scalar() or 0
    
    day_ago = datetime.utcnow() - timedelta(hours=24)
    total_last_24h = db.query(func.count(DBHomeVisit.id)).filter(
        DBHomeVisit.metabase_created_time >= day_ago
    ).scalar() or 0
    
    completed_last_24h = db.query(func.count(DBHomeVisit.id)).filter(
        DBHomeVisit.patient_status == "Completed",
        DBHomeVisit.completed_at >= day_ago
    ).scalar() or 0
    
    response_rate = round((completed_last_24h / total_last_24h * 100) if total_last_24h > 0 else 0, 2)
    
    # Get agent with most completed calls in last hour
    top_agent = db.query(
        DBHomeVisit.completed_by_agent_id,
        func.count(DBHomeVisit.id).label('count')
    ).filter(
        DBHomeVisit.completed_by_agent_id.isnot(None),
        DBHomeVisit.completed_at >= one_hour_ago
    ).group_by(DBHomeVisit.completed_by_agent_id).order_by(
        func.count(DBHomeVisit.id).desc()
    ).first()
    
    top_agent_name = "N/A"
    top_agent_id = None
    if top_agent and top_agent[0]:
        top_agent_id = top_agent[0]
        agent = db.query(User).filter(User.id == top_agent[0]).first()
        if agent:
            top_agent_name = f"{agent.first_name} {agent.last_name}"
    
    stats = {
        "new_in_last_hour": new_in_last_hour,
        "completed_in_last_hour": completed_in_last_hour,
        "active_agents": active_agents,
        "ongoing_calls": ongoing_calls,
        "response_rate": response_rate,
        "top_agent": {
            "id": top_agent_id,
            "name": top_agent_name,
            "completed": top_agent[1] if top_agent else 0
        } if top_agent else None,
        "timestamp": datetime.utcnow().isoformat()
    }
    
    return stats


# ==================== HELPER FUNCTIONS ====================

def case(whens, else_=0):
    """Helper for SQL CASE statements"""
    from sqlalchemy import case as sql_case
    return sql_case(whens, else_=else_)


# ==================== KEEP EXISTING ENDPOINTS ====================

@router.get("/daily-trend")
async def get_daily_trend(
    days: int = Query(30, ge=1, le=90),
    agent_id: Optional[int] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    city: Optional[str] = None,
    current_user: User = Depends(role_required(["admin", "marketing_agent", "agent"])),
    db: Session = Depends(get_db)
):
    """Get daily visit trends, scoped to the advanced filters"""
    start_dt, end_dt = resolve_date_range(days, start_date, end_date)
    
    query = db.query(
        func.date(DBHomeVisit.metabase_created_time).label('date'),
        func.count(DBHomeVisit.id).label('total'),
        func.sum(case((DBHomeVisit.patient_status == "Completed", 1), else_=0)).label('completed'),
        func.sum(case((DBHomeVisit.patient_status == "New", 1), else_=0)).label('new'),
        func.sum(case((DBHomeVisit.patient_status == "Pending Followup", 1), else_=0)).label('pending'),
        func.sum(case((DBHomeVisit.patient_status == "Unreachable", 1), else_=0)).label('unreachable'),
        func.sum(case((DBHomeVisit.patient_status == "Line Busy", 1), else_=0)).label('line_busy')
    ).filter(
        DBHomeVisit.metabase_created_time >= start_dt,
        DBHomeVisit.metabase_created_time <= end_dt
    )
    query = apply_city_filter(query, city)
    query = apply_agent_filter(query, agent_id, [
        DBHomeVisit.locked_by_agent_id, DBHomeVisit.completed_by_agent_id, DBHomeVisit.assigned_to_agent_id
    ])
    daily_data = query.group_by(func.date(DBHomeVisit.metabase_created_time)).order_by(
        func.date(DBHomeVisit.metabase_created_time)
    ).all()
    
    result = []
    for row in daily_data:
        result.append({
            "date": row.date.strftime("%Y-%m-%d") if row.date else "",
            "total": row.total or 0,
            "completed": row.completed or 0,
            "new": row.new or 0,
            "pending": row.pending or 0,
            "unreachable": row.unreachable or 0,
            "line_busy": row.line_busy or 0
        })
    
    return result


@router.get("/status-distribution")
async def get_status_distribution(
    days: Optional[int] = None,
    agent_id: Optional[int] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    city: Optional[str] = None,
    current_user: User = Depends(role_required(["admin", "marketing_agent", "agent"])),
    db: Session = Depends(get_db)
):
    """Get distribution of patient statuses, scoped to the advanced filters"""
    statuses = ['New', 'Pending Followup', 'Completed', 'Unreachable', 'Line Busy']
    colors = ['#3B82F6', '#F59E0B', '#10B981', '#EF4444', '#6B7280']
    has_filters = bool(days or start_date or end_date or agent_id or (city and city != "All"))
    start_dt, end_dt = resolve_date_range(days, start_date, end_date) if has_filters else (None, None)
    
    result = []
    for status, color in zip(statuses, colors):
        query = db.query(func.count(DBHomeVisit.id)).filter(
            DBHomeVisit.patient_status == status
        )
        if has_filters:
            query = query.filter(
                DBHomeVisit.metabase_created_time >= start_dt,
                DBHomeVisit.metabase_created_time <= end_dt
            )
        query = apply_city_filter(query, city)
        query = apply_agent_filter(query, agent_id, [
            DBHomeVisit.locked_by_agent_id, DBHomeVisit.completed_by_agent_id, DBHomeVisit.assigned_to_agent_id
        ])
        count = query.scalar() or 0
        
        if count > 0:
            result.append({
                "name": status,
                "value": count,
                "color": color
            })
    
    return result


@router.get("/hourly-activity")
async def get_hourly_activity(
    days: Optional[int] = None,
    agent_id: Optional[int] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    city: Optional[str] = None,
    current_user: User = Depends(role_required(["admin", "marketing_agent", "agent"])),
    db: Session = Depends(get_db)
):
    """Get hourly activity distribution, scoped to the advanced filters"""
    has_filters = bool(days or start_date or end_date or agent_id or (city and city != "All"))
    query = db.query(
        extract('hour', DBHomeVisit.metabase_created_time).label('hour'),
        func.count(DBHomeVisit.id).label('count')
    ).filter(
        DBHomeVisit.metabase_created_time.isnot(None)
    )
    if has_filters:
        start_dt, end_dt = resolve_date_range(days, start_date, end_date)
        query = query.filter(
            DBHomeVisit.metabase_created_time >= start_dt,
            DBHomeVisit.metabase_created_time <= end_dt
        )
    query = apply_city_filter(query, city)
    query = apply_agent_filter(query, agent_id, [
        DBHomeVisit.locked_by_agent_id, DBHomeVisit.completed_by_agent_id, DBHomeVisit.assigned_to_agent_id
    ])
    hourly_data = query.group_by('hour').order_by('hour').all()
    
    result = []
    for hour in range(24):
        count = next((h[1] for h in hourly_data if int(h[0]) == hour), 0)
        result.append({
            "hour": hour,
            "count": count,
            "label": f"{hour}:00"
        })
    
    return result


@router.get("/top-cities")
async def get_top_cities(
    limit: int = Query(10, ge=1, le=20),
    days: Optional[int] = None,
    agent_id: Optional[int] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    current_user: User = Depends(role_required(["admin", "marketing_agent", "agent"])),
    db: Session = Depends(get_db)
):
    """Get top cities by visit count, scoped to date range / agent filters"""
    has_filters = bool(days or start_date or end_date or agent_id)
    query = db.query(
        DBHomeVisit.patient_address_city,
        func.count(DBHomeVisit.id).label('count')
    ).filter(
        DBHomeVisit.patient_address_city.isnot(None),
        DBHomeVisit.patient_address_city != ''
    )
    if has_filters:
        start_dt, end_dt = resolve_date_range(days, start_date, end_date)
        query = query.filter(
            DBHomeVisit.metabase_created_time >= start_dt,
            DBHomeVisit.metabase_created_time <= end_dt
        )
    query = apply_agent_filter(query, agent_id, [
        DBHomeVisit.locked_by_agent_id, DBHomeVisit.completed_by_agent_id, DBHomeVisit.assigned_to_agent_id
    ])
    city_stats = query.group_by(DBHomeVisit.patient_address_city).order_by(
        func.count(DBHomeVisit.id).desc()
    ).limit(limit).all()
    
    return [
        {"city": city[0] or "Unknown", "count": city[1]}
        for city in city_stats
    ]


@router.get("/top-practitioners")
async def get_top_practitioners(
    limit: int = Query(10, ge=1, le=20),
    days: Optional[int] = None,
    agent_id: Optional[int] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    city: Optional[str] = None,
    current_user: User = Depends(role_required(["admin", "marketing_agent", "agent"])),
    db: Session = Depends(get_db)
):
    """Get top practitioners by referral count, scoped to the advanced filters"""
    has_filters = bool(days or start_date or end_date or agent_id or (city and city != "All"))
    query = db.query(
        DBHomeVisit.requesting_practitioner_name,
        func.count(DBHomeVisit.id).label('count')
    ).filter(
        DBHomeVisit.requesting_practitioner_name.isnot(None)
    )
    if has_filters:
        start_dt, end_dt = resolve_date_range(days, start_date, end_date)
        query = query.filter(
            DBHomeVisit.metabase_created_time >= start_dt,
            DBHomeVisit.metabase_created_time <= end_dt
        )
    query = apply_city_filter(query, city)
    query = apply_agent_filter(query, agent_id, [
        DBHomeVisit.locked_by_agent_id, DBHomeVisit.completed_by_agent_id, DBHomeVisit.assigned_to_agent_id
    ])
    practitioner_stats = query.group_by(DBHomeVisit.requesting_practitioner_name).order_by(
        func.count(DBHomeVisit.id).desc()
    ).limit(limit).all()
    
    return [
        {"practitioner": p[0] or "Unknown", "count": p[1]}
        for p in practitioner_stats
    ]


@router.get("/weekly-summary")
async def get_weekly_summary(
    agent_id: Optional[int] = None,
    city: Optional[str] = None,
    current_user: User = Depends(role_required(["admin", "marketing_agent", "agent"])),
    db: Session = Depends(get_db)
):
    """
    Get summary for the last 7 days. This widget is intentionally always a
    fixed rolling week (not affected by the Date Range filter), but still
    respects the Agent / City filters so it stays consistent with the rest
    of the filtered dashboard.
    """
    result = []
    
    for i in range(7):
        day_start = datetime.utcnow().replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=i)
        day_end = day_start + timedelta(days=1)
        
        day_name = day_start.strftime("%A")
        
        query = db.query(
            func.count(DBHomeVisit.id).label('total'),
            func.sum(case((DBHomeVisit.patient_status == "Completed", 1), else_=0)).label('completed')
        ).filter(
            DBHomeVisit.metabase_created_time >= day_start,
            DBHomeVisit.metabase_created_time < day_end
        )
        query = apply_city_filter(query, city)
        query = apply_agent_filter(query, agent_id, [
            DBHomeVisit.locked_by_agent_id, DBHomeVisit.completed_by_agent_id, DBHomeVisit.assigned_to_agent_id
        ])
        stats = query.first()
        
        result.append({
            "day": day_name,
            "date": day_start.strftime("%Y-%m-%d"),
            "total": stats.total or 0,
            "completed": stats.completed or 0
        })
    
    return result


@router.get("/user-activity")
async def get_user_activity_analytics(
    days: int = Query(30, ge=1, le=90),
    current_user: User = Depends(role_required(["admin"])),
    db: Session = Depends(get_db)
):
    """Get user activity analytics (Admin only)"""
    start_date = datetime.utcnow() - timedelta(days=days)
    
    user_actions = db.query(
        AuditLog.user_id,
        AuditLog.username,
        AuditLog.user_role,
        func.count(AuditLog.id).label('action_count')
    ).filter(
        AuditLog.created_at >= start_date
    ).group_by(
        AuditLog.user_id, AuditLog.username, AuditLog.user_role
    ).order_by(
        func.count(AuditLog.id).desc()
    ).all()
    
    top_users = user_actions[:10]
    top_user_ids = [u[0] for u in top_users]

    # One query covering every top user's action breakdown, instead of one
    # query per user inside the loop.
    breakdown_by_user = defaultdict(list)
    if top_user_ids:
        breakdown_rows = db.query(
            AuditLog.user_id,
            AuditLog.action,
            func.count(AuditLog.id).label('count')
        ).filter(
            AuditLog.user_id.in_(top_user_ids),
            AuditLog.created_at >= start_date
        ).group_by(AuditLog.user_id, AuditLog.action).all()

        for owner, action, count in breakdown_rows:
            breakdown_by_user[owner].append({"action": action, "count": count})

    result = []
    for user in top_users:
        result.append({
            "user_id": user[0],
            "username": user[1],
            "user_role": user[2],
            "total_actions": user[3],
            "action_breakdown": sorted(
                breakdown_by_user.get(user[0], []),
                key=lambda a: a["count"],
                reverse=True,
            )
        })

    return result


# ==================== WEBSOCKET BROADCAST ENDPOINTS ====================

@router.post("/broadcast")
async def broadcast_analytics(
    background_tasks: BackgroundTasks,
    current_user: User = Depends(role_required(["admin"])),
    db: Session = Depends(get_db)
):
    """Manually broadcast current analytics to all connected WebSocket clients."""
    one_hour_ago = datetime.utcnow() - timedelta(hours=1)
    
    new_in_last_hour = db.query(func.count(DBHomeVisit.id)).filter(
        DBHomeVisit.metabase_created_time >= one_hour_ago
    ).scalar() or 0
    
    ongoing_calls = db.query(func.count(DBHomeVisit.id)).filter(
        DBHomeVisit.agent_status == "Ongoing"
    ).scalar() or 0
    
    active_agents = db.query(User).filter(
        User.is_active == True,
        User.role.in_(AGENT_ROLES)
    ).count()
    
    # Get top agent by completed calls
    top_agent = db.query(
        DBHomeVisit.completed_by_agent_id,
        func.count(DBHomeVisit.id).label('count')
    ).filter(
        DBHomeVisit.completed_by_agent_id.isnot(None),
        DBHomeVisit.completed_at >= one_hour_ago
    ).group_by(DBHomeVisit.completed_by_agent_id).order_by(
        func.count(DBHomeVisit.id).desc()
    ).first()
    
    top_agent_name = "N/A"
    if top_agent and top_agent[0]:
        agent = db.query(User).filter(User.id == top_agent[0]).first()
        if agent:
            top_agent_name = f"{agent.first_name} {agent.last_name}"
    
    metrics = {
        "new_in_last_hour": new_in_last_hour,
        "ongoing_calls": ongoing_calls,
        "active_agents": active_agents,
        "top_agent": {
            "name": top_agent_name,
            "completed": top_agent[1] if top_agent else 0
        } if top_agent else None,
        "timestamp": datetime.utcnow().isoformat()
    }
    
    background_tasks.add_task(broadcast_analytics_update, metrics)
    
    return {
        "success": True,
        "message": "Analytics broadcast triggered",
        "metrics": metrics,
        "timestamp": datetime.utcnow().isoformat()
    }


@router.get("/export/json")
async def export_analytics_json(
    days: int = Query(30, ge=1, le=90),
    agent_id: Optional[int] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    city: Optional[str] = None,
    current_user: User = Depends(role_required(["admin"])),
    db: Session = Depends(get_db)
):
    """Export all analytics data as JSON (Admin only), scoped to the same advanced filters as the dashboard."""
    
    # NOTE: these are called by keyword, not position -- every one of these
    # helper endpoints now takes agent_id/start_date/end_date/city ahead of
    # current_user/db, so a positional call here would silently pass the
    # wrong values into the wrong parameters.
    summary = await get_analytics_summary(
        days=days, agent_id=agent_id, start_date=start_date, end_date=end_date, city=city,
        current_user=current_user, db=db
    )
    daily_trend = await get_daily_trend(
        days=days, agent_id=agent_id, start_date=start_date, end_date=end_date, city=city,
        current_user=current_user, db=db
    )
    status_dist = await get_status_distribution(
        days=days, agent_id=agent_id, start_date=start_date, end_date=end_date, city=city,
        current_user=current_user, db=db
    )
    hourly = await get_hourly_activity(
        days=days, agent_id=agent_id, start_date=start_date, end_date=end_date, city=city,
        current_user=current_user, db=db
    )
    top_cities = await get_top_cities(
        limit=10, days=days, agent_id=agent_id, start_date=start_date, end_date=end_date,
        current_user=current_user, db=db
    )
    top_practitioners = await get_top_practitioners(
        limit=10, days=days, agent_id=agent_id, start_date=start_date, end_date=end_date, city=city,
        current_user=current_user, db=db
    )
    weekly = await get_weekly_summary(agent_id=agent_id, city=city, current_user=current_user, db=db)
    agent_perf = await get_agents_performance(
        days=days, agent_id=agent_id, start_date=start_date, end_date=end_date, city=city,
        current_user=current_user, db=db
    )
    
    export_data = {
        "exported_at": datetime.utcnow().isoformat(),
        "date_range_days": days,
        "filters_applied": {
            "agent_id": agent_id,
            "start_date": start_date,
            "end_date": end_date,
            "city": city
        },
        "summary": summary.dict() if hasattr(summary, 'dict') else summary,
        "daily_trend": daily_trend,
        "status_distribution": status_dist,
        "hourly_activity": hourly,
        "top_cities": top_cities,
        "top_practitioners": top_practitioners,
        "weekly_summary": weekly,
        "agent_performance": agent_perf,
        "realtime_stats": await get_realtime_stats(current_user=current_user, db=db)
    }
    
    return export_data


@router.get("/websocket-status")
async def check_websocket_status(
    current_user: User = Depends(role_required(["admin", "marketing_agent", "agent"])),
):
    """Check WebSocket server connection status for analytics"""
    try:
        async with httpx.AsyncClient(timeout=2.0) as client:
            response = await client.get(f"{WEBSOCKET_SERVER_URL}/health")
            if response.status_code == 200:
                return {
                    "connected": True,
                    "url": WEBSOCKET_SERVER_URL,
                    "message": "WebSocket server is running",
                    "analytics_broadcasting": "enabled"
                }
            else:
                return {
                    "connected": False,
                    "url": WEBSOCKET_SERVER_URL,
                    "message": f"WebSocket server returned status {response.status_code}",
                    "analytics_broadcasting": "disabled"
                }
    except Exception as e:
        logger.warning(f"WebSocket status check failed: {e}")
        return {
            "connected": False,
            "url": WEBSOCKET_SERVER_URL,
            "message": "WebSocket server is unreachable",
            "analytics_broadcasting": "disabled"
        }


async def broadcast_periodic_analytics(db: Session):
    """Function to be called by scheduler for periodic analytics broadcast"""
    try:
        one_hour_ago = datetime.utcnow() - timedelta(hours=1)
        
        # Get top agent by completed calls
        top_agent = db.query(
            DBHomeVisit.completed_by_agent_id,
            func.count(DBHomeVisit.id).label('count')
        ).filter(
            DBHomeVisit.completed_by_agent_id.isnot(None),
            DBHomeVisit.completed_at >= one_hour_ago
        ).group_by(DBHomeVisit.completed_by_agent_id).order_by(
            func.count(DBHomeVisit.id).desc()
        ).first()
        
        top_agent_name = "N/A"
        if top_agent and top_agent[0]:
            agent = db.query(User).filter(User.id == top_agent[0]).first()
            if agent:
                top_agent_name = f"{agent.first_name} {agent.last_name}"
        
        metrics = {
            "new_in_last_hour": db.query(func.count(DBHomeVisit.id)).filter(
                DBHomeVisit.metabase_created_time >= one_hour_ago
            ).scalar() or 0,
            "ongoing_calls": db.query(func.count(DBHomeVisit.id)).filter(
                DBHomeVisit.agent_status == "Ongoing"
            ).scalar() or 0,
            "active_agents": db.query(User).filter(
                User.is_active == True,
                User.role.in_(AGENT_ROLES)
            ).count(),
            "top_agent": {
                "name": top_agent_name,
                "completed": top_agent[1] if top_agent else 0
            } if top_agent else None,
            "timestamp": datetime.utcnow().isoformat()
        }
        
        await broadcast_analytics_update(metrics)
        logger.info("Periodic analytics broadcast sent")
    except Exception as e:
        logger.error(f"Failed to send periodic analytics broadcast: {e}")
        
        
# backend/app/routers/analytics.py - ADD FILTERED EXPORT ENDPOINT

@router.post("/export/filtered")
async def export_filtered_analytics(
    request: ExportFilterRequest,
    current_user: User = Depends(role_required(["admin", "marketing_agent", "agent"])),
    db: Session = Depends(get_db)
):
    """
    Export analytics data with advanced filtering options.
    Returns filtered data in a structured format for Excel export.
    """
    from datetime import datetime, timedelta
    from sqlalchemy import and_, or_, func
    
    # Build the base query
    query = db.query(
        User.id.label('agent_id'),
        User.username,
        User.first_name,
        User.last_name,
        User.role.label('agent_role'),
        func.count(DBHomeVisit.id).label('total_calls'),
        func.sum(case((DBHomeVisit.patient_status == "Completed", 1), else_=0)).label('completed_calls'),
        func.sum(case((DBHomeVisit.patient_status == "Pending Followup", 1), else_=0)).label('pending_calls'),
        func.sum(case((DBHomeVisit.patient_status == "Unreachable", 1), else_=0)).label('unreachable_calls'),
        func.sum(case((DBHomeVisit.patient_status == "Line Busy", 1), else_=0)).label('line_busy_calls'),
        func.sum(case((DBHomeVisit.agent_status == "Ongoing", 1), else_=0)).label('ongoing_calls'),
        func.max(DBHomeVisit.locked_at).label('last_active')
    ).join(
        DBHomeVisit, 
        or_(
            DBHomeVisit.locked_by_agent_id == User.id,
            DBHomeVisit.completed_by_agent_id == User.id
        ),
        isouter=True
    ).filter(
        User.role.in_(AGENT_ROLES),
        User.is_active == True
    )
    
    # Apply filters from request
    if request.status != 'All':
        query = query.filter(DBHomeVisit.patient_status == request.status)
    
    if request.agent_role != 'All':
        # Same Enum caveat as AGENT_ROLES: map the incoming value string
        # ('agent') onto the enum member before filtering, and reject an
        # unknown role outright rather than forwarding an arbitrary
        # client-supplied string into the query.
        try:
            query = query.filter(User.role == UserRole(request.agent_role))
        except ValueError:
            raise HTTPException(
                status_code=400,
                detail=f"Unknown agent_role '{request.agent_role}'",
            )
    
    if request.agent_id:
        query = query.filter(
            or_(
                User.id == int(request.agent_id) if request.agent_id.isdigit() else False,
                User.username.contains(request.agent_id),
                func.concat(User.first_name, ' ', User.last_name).contains(request.agent_id)
            )
        )
    
    if request.start_date:
        start_date = datetime.fromisoformat(request.start_date)
        query = query.filter(DBHomeVisit.locked_at >= start_date)
    
    if request.end_date:
        end_date = datetime.fromisoformat(request.end_date)
        query = query.filter(DBHomeVisit.locked_at <= end_date)
    
    if request.search:
        search_term = f"%{request.search}%"
        query = query.filter(
            or_(
                DBHomeVisit.patient_name.like(search_term),
                User.username.like(search_term),
                func.concat(User.first_name, ' ', User.last_name).like(search_term)
            )
        )
    
    # Group by every non-aggregated selected column. Grouping by User.id
    # alone is rejected by MySQL's default ONLY_FULL_GROUP_BY sql_mode
    # because username/first_name/last_name/role are selected but ungrouped.
    query = query.group_by(
        User.id, User.username, User.first_name, User.last_name, User.role
    )
    
    # Having clause for completion rate filters
    if request.min_completion_rate or request.max_completion_rate:
        # Apply rate filters
        if request.min_completion_rate:
            query = query.having(
                (func.sum(case((DBHomeVisit.patient_status == "Completed", 1), else_=0)) / 
                 func.count(DBHomeVisit.id) * 100) >= float(request.min_completion_rate)
            )
        
        if request.max_completion_rate:
            query = query.having(
                (func.sum(case((DBHomeVisit.patient_status == "Completed", 1), else_=0)) / 
                 func.count(DBHomeVisit.id) * 100) <= float(request.max_completion_rate)
            )
    
    # Apply sorting
    sort_mapping = {
        'completion_rate_desc': (func.sum(case((DBHomeVisit.patient_status == "Completed", 1), else_=0)) / func.count(DBHomeVisit.id) * 100).desc(),
        'completion_rate_asc': (func.sum(case((DBHomeVisit.patient_status == "Completed", 1), else_=0)) / func.count(DBHomeVisit.id) * 100).asc(),
        'total_calls_desc': func.count(DBHomeVisit.id).desc(),
        'total_calls_asc': func.count(DBHomeVisit.id).asc(),
        'completed_calls_desc': func.sum(case((DBHomeVisit.patient_status == "Completed", 1), else_=0)).desc(),
        'completed_calls_asc': func.sum(case((DBHomeVisit.patient_status == "Completed", 1), else_=0)).asc(),
        'name_asc': User.first_name.asc(),
        'name_desc': User.first_name.desc(),
    }
    
    if request.sort_by in sort_mapping:
        query = query.order_by(sort_mapping[request.sort_by])
    
    # Execute query
    results = query.all()
    
    # Format response
    export_data = []
    for row in results:
        total_calls = row.total_calls or 0
        completed_calls = row.completed_calls or 0
        completion_rate = round((completed_calls / total_calls * 100) if total_calls > 0 else 0, 2)
        
        ongoing_calls = row.ongoing_calls or 0

        export_data.append({
            "agent_id": row.agent_id,
            "agent_name": f"{row.first_name} {row.last_name}".strip() or row.username,
            "agent_role": row.agent_role.value if hasattr(row.agent_role, 'value') else str(row.agent_role),
            "total_calls": total_calls,
            "completed_calls": completed_calls,
            "pending_calls": row.pending_calls or 0,
            "unreachable_calls": row.unreachable_calls or 0,
            "line_busy_calls": row.line_busy_calls or 0,
            "completion_rate": completion_rate,
            "ongoing_calls": ongoing_calls,
            "last_active": row.last_active.isoformat() if row.last_active else None,
            "status": "online" if ongoing_calls > 0 else "idle"
        })
    
    return {
        "total": len(export_data),
        "filters_applied": {
            "status": request.status,
            "agent_role": request.agent_role,
            "agent_id": request.agent_id,
            "start_date": request.start_date,
            "end_date": request.end_date,
            "search": request.search,
            "min_completion_rate": request.min_completion_rate,
            "max_completion_rate": request.max_completion_rate,
            "sort_by": request.sort_by,
            "show_only_active": request.show_only_active
        },
        "data": export_data,
        "exported_at": datetime.utcnow().isoformat()
    }
   