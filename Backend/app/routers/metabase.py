# backend/app/routers/metabase.py - COMPLETE WITH FIXED IMPORTS
from fastapi import APIRouter, Depends, HTTPException, BackgroundTasks, Request, Query, Header
from sqlalchemy.orm import Session
from app.database import get_db, SessionLocal
from app.auth import role_required
from app.database import User, DBHomeVisit
from app.config import settings
import os
import json
import requests
import logging
from datetime import datetime, timedelta
from pathlib import Path
import asyncio
import httpx
import hashlib
import hmac

router = APIRouter(prefix="/api/metabase", tags=["Metabase Integration"])
logger = logging.getLogger(__name__)

# Metabase Configuration
METABASE_URL = os.getenv("METABASE_BASE_URL", "").rstrip('/')
METABASE_USERNAME = os.getenv("METABASE_USERNAME", "")
METABASE_PASSWORD = os.getenv("METABASE_PASSWORD", "")
METABASE_CARD_ID = int(os.getenv("METABASE_CARD_ID", "2293"))
METABASE_WEBHOOK_SECRET = os.getenv("METABASE_WEBHOOK_SECRET", "")
if not METABASE_WEBHOOK_SECRET:
    logger.warning(
        "⚠️ METABASE_WEBHOOK_SECRET is not set - /api/metabase/webhook will "
        "refuse every request (503) until it is configured in .env"
    )

# WebSocket Server Configuration
# Default matches visits.py / analytics.py; without it an unset env var
# produced request URLs like "None/broadcast/new-records".
WEBSOCKET_SERVER_URL = os.getenv("WEBSOCKET_SERVER_URL", "http://localhost:8001")

# Webhook Secret (set this in .env for security)
WEBHOOK_SECRET = os.getenv("METABASE_WEBHOOK_SECRET")

# Cache file path - store in a persistent location
CACHE_DIR = Path(os.path.dirname(os.path.dirname(os.path.dirname(__file__)))) / ".cache"
CACHE_DIR.mkdir(exist_ok=True)
SESSION_CACHE_FILE = CACHE_DIR / "metabase_session.json"
LAST_SYNC_FILE = CACHE_DIR / "last_sync_time.json"


def _restrict_permissions(path) -> None:
    """chmod 0600 a file holding credential material (no-op on Windows)."""
    try:
        os.chmod(path, 0o600)
    except OSError as e:
        logger.debug(f"Could not restrict permissions on {path}: {e}")


# The cache directory itself holds the Metabase session token, so keep it
# owner-only too.
try:
    os.chmod(CACHE_DIR, 0o700)
except OSError:
    pass

# In-memory cache as fallback (if file write fails)
_in_memory_session = {
    "session_id": None,
    "expires_at": None
}

_last_sync_cache = {
    "last_sync_time": None,
    "last_record_id": None
}

# ==================== WEBSOCKET BROADCAST FUNCTIONS ====================

async def broadcast_new_records_to_websocket(records: list):
    """
    Broadcast new records to WebSocket server for real-time notification
    to all connected clients.
    """
    if not records:
        logger.info("No new records to broadcast")
        return

    try:
        async with httpx.AsyncClient(timeout=3.0) as client:
            response = await client.post(
                f"{WEBSOCKET_SERVER_URL}/broadcast/new-records",
                json={"records": records},
                # websocket_server.py guards its broadcast endpoints with
                # require_internal_secret; without this header every
                # new-record broadcast was silently rejected with a 401.
                headers={"X-Internal-Secret": settings.INTERNAL_SERVICE_SECRET},
            )
            if response.status_code == 200:
                logger.info(f"✅ Broadcasted {len(records)} new records to WebSocket server")
            else:
                logger.warning(f"Broadcast returned status {response.status_code}")
    except httpx.ConnectError:
        logger.warning(f"⚠️ Cannot connect to WebSocket server at {WEBSOCKET_SERVER_URL}")
    except Exception as e:
        logger.error(f"Failed to broadcast new records: {e}")


def broadcast_new_records_sync(records: list):
    """Synchronous wrapper for broadcasting new records (for background tasks)"""
    try:
        import httpx
        with httpx.Client(timeout=2.0) as client:
            response = client.post(
                f"{WEBSOCKET_SERVER_URL}/broadcast/new-records",
                json={"records": records},
                headers={"X-Internal-Secret": settings.INTERNAL_SERVICE_SECRET},
            )
            if response.status_code == 200:
                logger.info(f"✅ Broadcasted {len(records)} new records to WebSocket server")
    except Exception as e:
        logger.warning(f"Could not broadcast new records (sync): {e}")


# ==================== LAST SYNC TRACKING ====================

def get_last_sync_info():
    """Get last sync time and last record ID from cache"""
    try:
        if LAST_SYNC_FILE.exists():
            with open(LAST_SYNC_FILE, 'r') as f:
                data = json.load(f)
                return data.get("last_sync_time"), data.get("last_record_id")
    except Exception as e:
        logger.warning(f"Failed to read last sync file: {e}")

    return _last_sync_cache["last_sync_time"], _last_sync_cache["last_record_id"]


def update_last_sync_info(last_record_id: str = None):
    """Update last sync time and record ID in cache"""
    current_time = datetime.utcnow().isoformat()
    last_sync_time, _ = get_last_sync_info()

    data = {
        "last_sync_time": current_time,
        "last_record_id": last_record_id
    }

    _last_sync_cache["last_sync_time"] = current_time
    if last_record_id:
        _last_sync_cache["last_record_id"] = last_record_id

    try:
        with open(LAST_SYNC_FILE, 'w') as f:
            json.dump(data, f, indent=2)
    except Exception as e:
        logger.warning(f"Failed to write last sync file: {e}")


# ==================== METABASE SESSION MANAGEMENT ====================

def get_metabase_session(force_refresh: bool = False) -> str:
    """
    Get Metabase session token with caching.
    Reuses existing session for up to 12 hours.
    """

    # Check if we have a valid cached session
    if not force_refresh:
        # Try file cache first
        if SESSION_CACHE_FILE.exists():
            try:
                with open(SESSION_CACHE_FILE, 'r') as f:
                    cache = json.load(f)
                    expires_at = datetime.fromisoformat(cache['expires_at'])

                    if expires_at > datetime.utcnow():
                        logger.info("✅ Using cached Metabase session (from file)")
                        return cache['session_id']
                    else:
                        logger.info("⚠️ Cached session expired, getting new one")
            except Exception as e:
                logger.warning(f"Failed to read session cache: {e}")

        # Check in-memory cache as fallback
        if _in_memory_session["session_id"] and _in_memory_session["expires_at"]:
            if _in_memory_session["expires_at"] > datetime.utcnow():
                logger.info("✅ Using cached Metabase session (from memory)")
                return _in_memory_session["session_id"]

    # Get new session from Metabase
    url = f"{METABASE_URL}/api/session"
    try:
        logger.info("🔄 Requesting new Metabase session...")
        response = requests.post(
            url,
            json={"username": METABASE_USERNAME, "password": METABASE_PASSWORD},
            timeout=10
        )
        response.raise_for_status()
        session_id = response.json()["id"]

        # Session expires in 14 days, but we'll cache for 12 hours to be safe
        expires_at = datetime.utcnow() + timedelta(hours=12)

        # Save to file cache
        try:
            cache_data = {
                "session_id": session_id,
                "expires_at": expires_at.isoformat(),
                "created_at": datetime.utcnow().isoformat()
            }
            # 0600 before writing: this file holds a live Metabase session
            # token, and it was previously created with the default umask
            # (world-readable on most systems).
            with open(SESSION_CACHE_FILE, 'w') as f:
                json.dump(cache_data, f, indent=2)
            _restrict_permissions(SESSION_CACHE_FILE)
            logger.info(f"✅ Session cached to file (expires at {expires_at})")
        except Exception as e:
            logger.warning(f"Failed to write session cache to file: {e}")

        # Save to memory cache
        _in_memory_session["session_id"] = session_id
        _in_memory_session["expires_at"] = expires_at

        logger.info("✅ Successfully obtained new Metabase session")
        return session_id

    except requests.exceptions.RequestException as e:
        # Full detail (including the Metabase URL and its response body)
        # stays in the server log; the client gets a generic message.
        logger.exception(f"❌ Failed to authenticate with Metabase: {e}")
        raise HTTPException(
            status_code=502,
            detail="Upstream data source is unavailable."
        )


def clear_session_cache():
    """Clear the session cache (useful for debugging)"""
    try:
        if SESSION_CACHE_FILE.exists():
            SESSION_CACHE_FILE.unlink()
            logger.info("Session cache file cleared")
        _in_memory_session["session_id"] = None
        _in_memory_session["expires_at"] = None
        logger.info("In-memory session cache cleared")
    except Exception as e:
        logger.error(f"Failed to clear cache: {e}")


# ==================== MAIN SYNC FUNCTION ====================

def sync_metabase_to_mysql(db: Session, broadcast: bool = True, is_webhook: bool = False):
    """
    Fetch data from Metabase and inject into MySQL.
    Returns stats dictionary with inserted, updated, skipped counts.
    If broadcast=True, sends WebSocket notifications for new records.
    """

    new_records_list = []

    try:
        logger.info("=" * 50)
        logger.info(f"Starting Metabase to MySQL sync... (Webhook: {is_webhook})")

        # 1. Get Metabase session (uses cache)
        session_id = get_metabase_session()
        headers = {"X-Metabase-Session": session_id}

        # 2. Fetch data from Metabase card
        url = f"{METABASE_URL}/api/card/{METABASE_CARD_ID}/query/json"
        logger.info(f"Fetching from: {url}")

        response = requests.post(url, headers=headers, json={}, timeout=30)

        if response.status_code != 200:
            logger.error(f"Failed to fetch data: {response.status_code}")
            logger.error(f"Response: {response.text}")
            return {"error": f"HTTP {response.status_code}", "message": response.text}

        data = response.json()
        logger.info("Successfully fetched data from Metabase")

        # Extract rows
        rows = []
        columns = []

        if isinstance(data, dict):
            if "data" in data and isinstance(data["data"], dict):
                rows = data["data"].get("rows", [])
                columns = [col.get("name") for col in data["data"].get("cols", [])]
                logger.info(f"Format: data.data.rows - {len(rows)} rows")
            elif "rows" in data:
                rows = data["rows"]
                columns = data.get("cols", [])
                logger.info(f"Format: data.rows - {len(rows)} rows")
            elif "results" in data:
                rows = data["results"]
                logger.info(f"Format: data.results - {len(rows)} rows")
        elif isinstance(data, list):
            rows = data
            logger.info(f"Format: direct array - {len(rows)} rows")

        if not rows:
            logger.warning("No data rows found in response")
            return {"error": "No data rows found", "sample": str(data)[:200]}

        logger.info(f"Processing {len(rows)} records")

        new_records = 0
        updated_records = 0
        skipped_records = 0
        last_record_id = None

        # Preload every visit this batch could touch in ONE query. The loop
        # below used to run `SELECT ... WHERE id = ?` per row, so a 5,000-row
        # Metabase card meant 5,000 round trips on every scheduled sync (which
        # runs once a minute).
        # For list-shaped rows the id lives at whichever position the 'id'
        # column occupies; fall back to column 0 only if there is no header.
        id_column_index = None
        for index, column in enumerate(columns or []):
            if isinstance(column, str) and column.lower().replace(' ', '_') == 'id':
                id_column_index = index
                break

        incoming_ids = set()
        for row in rows:
            if isinstance(row, dict):
                candidate = row.get('ID') or row.get('id')
            elif isinstance(row, list) and row:
                position = id_column_index if id_column_index is not None else 0
                candidate = row[position] if position < len(row) else None
            else:
                candidate = None
            if candidate:
                incoming_ids.add(str(candidate))

        existing_by_id = {}
        if incoming_ids:
            id_list = list(incoming_ids)
            # Chunked so a very large card doesn't build one enormous IN ().
            for chunk_start in range(0, len(id_list), 1000):
                chunk = id_list[chunk_start:chunk_start + 1000]
                for visit in db.query(DBHomeVisit).filter(DBHomeVisit.id.in_(chunk)).all():
                    existing_by_id[visit.id] = visit

        for row_index, row in enumerate(rows):
            try:
                record_id = None
                visit_data = {}

                # Handle different row formats
                if isinstance(row, dict):
                    record_id = str(row.get('ID') or row.get('id', ''))
                    visit_data = {
                        'id': record_id,
                        'requesting_practitioner_name': row.get('Requesting Practitioner Name') or row.get('requesting_practitioner_name'),
                        'patient_name': row.get('Patient Name') or row.get('patient_name', 'Unknown'),
                        'patient_birthdate': row.get('Patient Birthdate') or row.get('patient_birthdate'),
                        'patient_contact_number': row.get('Patient Contact Number') or row.get('patient_contact_number'),
                        'patient_address_city': row.get('Patient Address City') or row.get('patient_address_city'),
                        'metabase_created_time': row.get('Created Time') or row.get('created_time') or row.get('metabase_created_time'),
                    }

                elif isinstance(row, list) and columns and len(columns) > 0:
                    try:
                        record_id = str(row[0]) if len(row) > 0 and row[0] else None

                        for i, col in enumerate(columns):
                            if i < len(row):
                                col_lower = col.lower().replace(' ', '_')
                                if col_lower == 'id':
                                    record_id = str(row[i])
                                elif col_lower == 'requesting_practitioner_name':
                                    visit_data['requesting_practitioner_name'] = str(row[i]) if row[i] else None
                                elif col_lower == 'patient_name':
                                    visit_data['patient_name'] = str(row[i]) if row[i] else 'Unknown'
                                elif col_lower == 'patient_birthdate':
                                    visit_data['patient_birthdate'] = str(row[i]) if row[i] else None
                                elif col_lower == 'patient_contact_number':
                                    visit_data['patient_contact_number'] = str(row[i]) if row[i] else None
                                elif col_lower == 'patient_address_city':
                                    visit_data['patient_address_city'] = str(row[i]) if row[i] else None
                                elif col_lower in ['created_time', 'metabase_created_time']:
                                    visit_data['metabase_created_time'] = str(row[i]) if row[i] else None

                        visit_data['id'] = record_id

                    except Exception as e:
                        logger.warning(f"Error mapping columns: {e}")
                        if len(row) >= 7:
                            record_id = str(row[0]) if row[0] else None
                            visit_data = {
                                'id': record_id,
                                'requesting_practitioner_name': str(row[1]) if len(row) > 1 and row[1] else None,
                                'patient_name': str(row[2]) if len(row) > 2 and row[2] else 'Unknown',
                                'patient_birthdate': str(row[3]) if len(row) > 3 and row[3] else None,
                                'patient_contact_number': str(row[4]) if len(row) > 4 and row[4] else None,
                                'patient_address_city': str(row[5]) if len(row) > 5 and row[5] else None,
                                'metabase_created_time': str(row[6]) if len(row) > 6 and row[6] else None,
                            }

                elif isinstance(row, list) and len(row) >= 7:
                    record_id = str(row[0]) if row[0] else None
                    visit_data = {
                        'id': record_id,
                        'requesting_practitioner_name': str(row[1]) if len(row) > 1 and row[1] else None,
                        'patient_name': str(row[2]) if len(row) > 2 and row[2] else 'Unknown',
                        'patient_birthdate': str(row[3]) if len(row) > 3 and row[3] else None,
                        'patient_contact_number': str(row[4]) if len(row) > 4 and row[4] else None,
                        'patient_address_city': str(row[5]) if len(row) > 5 and row[5] else None,
                        'metabase_created_time': str(row[6]) if len(row) > 6 and row[6] else None,
                    }
                else:
                    logger.warning(f"Unknown row format at index {row_index}: {type(row)}")
                    skipped_records += 1
                    continue

                if not record_id:
                    logger.warning(f"No ID found for row {row_index}")
                    skipped_records += 1
                    continue

                if not visit_data.get('patient_name'):
                    visit_data['patient_name'] = 'Unknown'

                # Track last record ID for incremental sync
                if not last_record_id:
                    last_record_id = record_id

                if row_index == 0:
                    logger.info(f"Sample record {row_index}: ID={record_id}, Name={visit_data.get('patient_name')}")

                if record_id in existing_by_id:
                    existing = existing_by_id[record_id]
                else:
                    # The preload guesses the id from column 0 for list-shaped
                    # rows, but the authoritative record_id is resolved above
                    # from the named 'id' column, which is not guaranteed to be
                    # first. Fall back to a targeted lookup so a column-order
                    # change can never make an existing row look new -- that
                    # would attempt a duplicate-PK INSERT and abort the whole
                    # sync at commit time.
                    existing = db.query(DBHomeVisit).filter(
                        DBHomeVisit.id == record_id
                    ).first()
                    if existing is not None:
                        existing_by_id[record_id] = existing

                if existing:
                    changed = False
                    for key, value in visit_data.items():
                        if key != 'id' and value is not None and getattr(existing, key) != value:
                            setattr(existing, key, value)
                            changed = True
                    if changed:
                        updated_records += 1
                    else:
                        skipped_records += 1
                else:
                    # NEW RECORD DETECTED - Track for broadcast
                    new_visit = DBHomeVisit(
                        id=visit_data['id'],
                        requesting_practitioner_name=visit_data.get('requesting_practitioner_name'),
                        patient_name=visit_data.get('patient_name', 'Unknown'),
                        patient_birthdate=visit_data.get('patient_birthdate'),
                        patient_contact_number=visit_data.get('patient_contact_number'),
                        patient_address_city=visit_data.get('patient_address_city'),
                        metabase_created_time=visit_data.get('metabase_created_time'),
                        patient_status='New',
                        agent_status='Available'
                    )
                    db.add(new_visit)
                    existing_by_id[record_id] = new_visit
                    new_records += 1

                    # Store new record info for broadcast
                    new_records_list.append({
                        "id": record_id,
                        "patient_name": visit_data.get('patient_name', 'Unknown'),
                        "patient_address_city": visit_data.get('patient_address_city'),
                        "requesting_practitioner_name": visit_data.get('requesting_practitioner_name'),
                        "metabase_created_time": visit_data.get('metabase_created_time')
                    })

                    logger.info(f"✅ Inserted new record: {record_id} - {visit_data.get('patient_name')}")

            except Exception as e:
                logger.error(f"Error processing row {row_index}: {e}")
                skipped_records += 1

        # Commit changes to database
        if new_records > 0 or updated_records > 0:
            db.commit()
            logger.info(f"✅ Sync completed: {new_records} inserted, {updated_records} updated, {skipped_records} skipped")

            # Update last sync info
            update_last_sync_info(last_record_id)

            # Broadcast new records to WebSocket server for real-time notifications
            if broadcast and new_records_list:
                try:
                    # Use synchronous version for background task
                    broadcast_new_records_sync(new_records_list)
                    logger.info(f"📢 Broadcasted {len(new_records_list)} new records to WebSocket server")
                except Exception as e:
                    logger.warning(f"Could not broadcast new records: {e}")
        else:
            logger.info(f"No changes to commit. New: {new_records}, Updated: {updated_records}, Skipped: {skipped_records}")

        return {
            "inserted": new_records,
            "updated": updated_records,
            "skipped": skipped_records,
            "total": len(rows),
            "new_records": new_records_list if new_records_list else [],
            "is_webhook": is_webhook
        }

    except Exception as e:
        logger.error(f"Sync failed: {e}")
        import traceback
        traceback.print_exc()
        db.rollback()
        return {"error": str(e)}


# ==================== BACKGROUND SYNC ====================


def run_sync_in_background(is_webhook: bool = False, broadcast: bool = True):
    """
    Run a sync on its OWN database session.

    BackgroundTasks used to be handed the request's `db` from
    Depends(get_db). Since FastAPI 0.106 a yield-dependency's teardown runs
    *before* background tasks execute, so by the time the task started the
    session was already closed and the sync failed on a closed connection.
    Opening a fresh session here is the supported pattern.
    """
    db = SessionLocal()
    try:
        return sync_metabase_to_mysql(db, broadcast=broadcast, is_webhook=is_webhook)
    except Exception as e:
        logger.error(f"Background sync failed: {e}")
        return {"error": str(e)}
    finally:
        db.close()


# ==================== WEBHOOK ENDPOINT ====================

@router.post("/webhook")
async def metabase_webhook(
    request: Request,
    background_tasks: BackgroundTasks,
    x_webhook_signature: str = Header(None),
    db: Session = Depends(get_db)
):
    """
    Webhook endpoint for Metabase to trigger sync immediately when new data arrives.
    """

    logger.info("=" * 60)
    logger.info("📡 METABASE WEBHOOK RECEIVED")

    # Fail CLOSED when no secret is configured.
    #
    # This used to be `if METABASE_WEBHOOK_SECRET:` -- i.e. with the secret
    # unset (which is the case in the current .env) the endpoint accepted
    # anyone who found the URL and let them trigger unlimited Metabase
    # syncs, each one a full card query plus a write pass over the visits
    # table. An unauthenticated endpoint that is only *sometimes*
    # authenticated is the worst of both worlds, so refuse to serve at all
    # until the secret is set.
    if not METABASE_WEBHOOK_SECRET:
        logger.error(
            "Webhook rejected: METABASE_WEBHOOK_SECRET is not configured. "
            "Set it in .env (and on the Metabase side) to enable this endpoint."
        )
        raise HTTPException(
            status_code=503,
            detail="Webhook endpoint is not configured.",
        )

    # Constant-time compare to avoid leaking the secret via timing.
    if not x_webhook_signature or not hmac.compare_digest(x_webhook_signature, METABASE_WEBHOOK_SECRET):
        logger.warning("❌ Webhook rejected: missing or invalid signature")
        raise HTTPException(status_code=401, detail="Invalid webhook signature")

    # Parse webhook payload
    try:
        payload = await request.json()
        # Log only the shape. The previous version dumped 500 characters of
        # the raw body into the application log, and that body can carry
        # patient records.
        logger.info(
            "Webhook payload received: type=%s keys=%s",
            type(payload).__name__,
            sorted(payload.keys())[:20] if isinstance(payload, dict) else "n/a",
        )

        event_type = payload.get("event", payload.get("type", "unknown"))
        logger.info(f"Event type: {event_type}")

    except Exception as e:
        logger.warning(f"Could not parse payload: {e}")
        payload = None

    # Trigger sync in background
    background_tasks.add_task(run_sync_in_background, True, True)

    return {
        "status": "received",
        "message": "Webhook received, sync triggered",
        "timestamp": datetime.utcnow().isoformat()
    }


# ==================== TEST WEBHOOK ENDPOINT ====================

@router.post("/webhook/test")
async def test_webhook(
    current_user: User = Depends(role_required(["admin"])),
    background_tasks: BackgroundTasks = None,
    db: Session = Depends(get_db)
):
    """Test endpoint to simulate a webhook call."""

    logger.info("🔧 TEST WEBHOOK TRIGGERED")

    if background_tasks:
        background_tasks.add_task(run_sync_in_background, True, True)
        result = "Background task started"
    else:
        result = sync_metabase_to_mysql(db, True, True)

    return {
        "status": "success",
        "message": "Test webhook triggered",
        "timestamp": datetime.utcnow().isoformat(),
        "result": result
    }


# ==================== EXISTING ENDPOINTS ====================

@router.post("/sync")
async def manual_sync(
    background_tasks: BackgroundTasks,
    current_user: User = Depends(role_required(["admin"])),
    db: Session = Depends(get_db)
):
    """Trigger Metabase sync (runs in background)"""
    background_tasks.add_task(run_sync_in_background, False, True)
    return {
        "message": "Sync started in background",
        "success": True,
        "timestamp": datetime.utcnow().isoformat()
    }


@router.post("/sync-now")
async def sync_now(
    current_user: User = Depends(role_required(["admin"])),
    db: Session = Depends(get_db)
):
    """Sync immediately (waits for completion)"""
    result = sync_metabase_to_mysql(db, True, False)
    return {
        "message": "Sync completed",
        "success": True,
        "result": result,
        "timestamp": datetime.utcnow().isoformat()
    }


@router.post("/clear-cache")
async def clear_cache(
    current_user: User = Depends(role_required(["admin"]))
):
    """Clear the Metabase session cache (for debugging)"""
    clear_session_cache()
    return {
        "message": "Session cache cleared",
        "success": True,
        "timestamp": datetime.utcnow().isoformat()
    }


@router.get("/cache-status")
async def get_cache_status(
    current_user: User = Depends(role_required(["admin"]))
):
    """Check if session cache is valid"""
    cache_valid = False
    cache_info = None

    if SESSION_CACHE_FILE.exists():
        try:
            with open(SESSION_CACHE_FILE, 'r') as f:
                cache = json.load(f)
                expires_at = datetime.fromisoformat(cache['expires_at'])
                cache_valid = expires_at > datetime.utcnow()
                cache_info = {
                    "expires_at": cache['expires_at'],
                    "valid": cache_valid,
                    "time_remaining": str(expires_at - datetime.utcnow()) if cache_valid else "expired"
                }
        except Exception as e:
            cache_info = {"error": str(e)}

    return {
        "cache_file_exists": SESSION_CACHE_FILE.exists(),
        "cache_valid": cache_valid,
        "cache_info": cache_info,
        "in_memory_valid": _in_memory_session["session_id"] is not None and
                          _in_memory_session["expires_at"] and
                          _in_memory_session["expires_at"] > datetime.utcnow()
    }


@router.get("/visits")
async def get_synced_visits(
    skip: int = 0,
    limit: int = 100,
    current_user: User = Depends(role_required(["admin"])),
    db: Session = Depends(get_db)
):
    """Get synced visits from database"""
    visits = db.query(DBHomeVisit).order_by(
        DBHomeVisit.metabase_created_time.desc()
    ).offset(skip).limit(limit).all()

    return {
        "total": len(visits),
        "visits": [
            {
                "id": v.id,
                "patient_name": v.patient_name,
                "requesting_practitioner": v.requesting_practitioner_name,
                "patient_contact": v.patient_contact_number,
                "patient_address": v.patient_address_city,
                "status": v.patient_status,
                "created_time": v.metabase_created_time
            } for v in visits
        ]
    }


@router.get("/stats")
async def get_sync_stats(
    current_user: User = Depends(role_required(["admin"])),
    db: Session = Depends(get_db)
):
    """Get sync statistics"""
    total = db.query(DBHomeVisit).count()
    new = db.query(DBHomeVisit).filter(DBHomeVisit.patient_status == "New").count()
    pending = db.query(DBHomeVisit).filter(DBHomeVisit.patient_status == "Pending Followup").count()
    completed = db.query(DBHomeVisit).filter(DBHomeVisit.patient_status == "Completed").count()
    ongoing = db.query(DBHomeVisit).filter(DBHomeVisit.agent_status == "Ongoing").count()

    last_sync_time, last_record_id = get_last_sync_info()

    return {
        "total_visits": total,
        "new_visits": new,
        "pending_followup": pending,
        "completed": completed,
        "ongoing_calls": ongoing,
        "last_sync_time": last_sync_time,
        "last_record_id": last_record_id,
        "timestamp": datetime.utcnow().isoformat()
    }


@router.post("/test-connection")
async def test_connection(
    current_user: User = Depends(role_required(["admin"]))
):
    """Test Metabase connection"""
    try:
        session_id = get_metabase_session(force_refresh=True)
        return {
            "success": True,
            "message": "Successfully connected to Metabase",
            "session_id": session_id[:20] + "...",
            "timestamp": datetime.utcnow().isoformat()
        }
    except Exception as e:
        logger.exception(f"Metabase connection test failed: {e}")
        return {
            "success": False,
            "message": "Failed to connect to Metabase. See server logs for detail.",
            "timestamp": datetime.utcnow().isoformat()
        }


@router.get("/scheduler-status")
async def get_scheduler_status(
    current_user: User = Depends(role_required(["admin"])),
):
    """Get auto-sync scheduler status"""
    from app.services.scheduler import get_scheduler

    scheduler = get_scheduler()
    status = scheduler.get_status()

    last_sync_time, last_record_id = get_last_sync_info()

    return {
        "auto_sync_enabled": status["running"],
        "interval_minutes": status["interval_minutes"],
        "last_sync_time": status["last_sync_time"],
        "last_sync_result": status["last_sync_result"],
        "websocket_server": WEBSOCKET_SERVER_URL,
        "last_incremental_sync": last_sync_time,
        "last_record_id": last_record_id
    }


@router.post("/scheduler/start")
async def start_scheduler_manual(
    current_user: User = Depends(role_required(["admin"])),
):
    """Manually start auto-sync scheduler"""
    from app.services.scheduler import start_scheduler

    start_scheduler()
    return {
        "message": "Auto-sync scheduler started",
        "success": True,
        "timestamp": datetime.utcnow().isoformat()
    }


@router.post("/scheduler/stop")
async def stop_scheduler_manual(
    current_user: User = Depends(role_required(["admin"])),
):
    """Manually stop auto-sync scheduler"""
    from app.services.scheduler import stop_scheduler

    stop_scheduler()
    return {
        "message": "Auto-sync scheduler stopped",
        "success": True,
        "timestamp": datetime.utcnow().isoformat()
    }


@router.get("/websocket-status")
async def get_websocket_status(
    current_user: User = Depends(role_required(["admin"])),
):
    """Check WebSocket server connection status"""
    try:
        async with httpx.AsyncClient(timeout=2.0) as client:
            response = await client.get(f"{WEBSOCKET_SERVER_URL}/health")
            if response.status_code == 200:
                return {
                    "connected": True,
                    "url": WEBSOCKET_SERVER_URL,
                    "status": response.json(),
                    "timestamp": datetime.utcnow().isoformat()
                }
            else:
                return {
                    "connected": False,
                    "url": WEBSOCKET_SERVER_URL,
                    "error": f"HTTP {response.status_code}",
                    "timestamp": datetime.utcnow().isoformat()
                }
    except Exception as e:
        logger.warning(f"WebSocket status check failed: {e}")
        return {
            "connected": False,
            "url": WEBSOCKET_SERVER_URL,
            "error": "unreachable",
            "timestamp": datetime.utcnow().isoformat()
        }