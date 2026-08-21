# backend/websocket_server.py - FIXED BROADCAST ENDPOINT

import asyncio
import json
import logging
from datetime import datetime, timezone, timedelta
from typing import Set, Dict, Optional, List
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException, Query, BackgroundTasks, Header, Depends, status
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
import uvicorn
import jwt
import os
import sys
import requests
import threading
import time
import hmac
from dotenv import load_dotenv

# Add parent directory to path and import app config
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from app.config import settings
from app.database import SessionLocal, DBHomeVisit, User, UserSession
from sqlalchemy import func

load_dotenv()

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

# ============ CONFIGURATION ============
SECRET_KEY = settings.SECRET_KEY
ALGORITHM = settings.ALGORITHM
# Disabling JWT validation makes this server accept ANY connection and
# trust client-supplied user_id/user_role query params -- i.e. anyone can
# claim to be an admin. It now requires BOTH switches, so a single stray
# environment variable cannot turn authentication off.
_BYPASS_REQUESTED = os.getenv("BYPASS_JWT_VALIDATION", "False").lower() == "true"
BYPASS_JWT_VALIDATION = _BYPASS_REQUESTED and settings.ALLOW_INSECURE_DEV_AUTH

if _BYPASS_REQUESTED and not BYPASS_JWT_VALIDATION:
    logger.error(
        "BYPASS_JWT_VALIDATION=true was IGNORED because ALLOW_INSECURE_DEV_AUTH "
        "is not set. Set both only on a developer machine, never in production."
    )
elif BYPASS_JWT_VALIDATION:
    logger.critical(
        "!!! WEBSOCKET AUTHENTICATION IS DISABLED (BYPASS_JWT_VALIDATION + "
        "ALLOW_INSECURE_DEV_AUTH). Any client can impersonate any user. !!!"
    )

# Metabase Configuration - no hardcoded credential fallbacks; must come from .env
METABASE_URL = os.getenv("METABASE_BASE_URL", "").rstrip('/')
METABASE_USERNAME = os.getenv("METABASE_USERNAME", "")
METABASE_PASSWORD = os.getenv("METABASE_PASSWORD", "")
METABASE_CARD_ID = int(os.getenv("METABASE_CARD_ID", "2293"))

# Shared secret for internal service-to-service calls (backend -> this ws server)
INTERNAL_SERVICE_SECRET = os.getenv("INTERNAL_SERVICE_SECRET", "")
if not INTERNAL_SERVICE_SECRET:
    logger.warning("⚠️ INTERNAL_SERVICE_SECRET is not set - broadcast endpoints are UNPROTECTED")

# Polling Configuration
POLL_INTERVAL_SECONDS = 3  # Check every 3 seconds for new records
LAST_RECORD_ID_FILE = os.path.join(os.path.dirname(__file__), ".cache", "last_record_id.txt")

# ============ CACHE DIRECTORY ============
CACHE_DIR = os.path.join(os.path.dirname(__file__), ".cache")
os.makedirs(CACHE_DIR, exist_ok=True)

# ============ PYDANTIC MODELS ============

class BroadcastRequest(BaseModel):
    """Model for broadcast requests"""
    type: str
    data: dict
    exclude_user_id: Optional[int] = None

class BroadcastAnalyticsRequest(BaseModel):
    """Model for analytics broadcast requests"""
    metrics: dict
    exclude_user_id: Optional[int] = None


# ============ METABASE SYNC HELPER ============


def _record_sort_key(record_id):
    """
    Order key for Metabase record ids.

    Ids are numeric strings, so they must be compared as numbers; falling
    back to (0, str) keeps any non-numeric id sortable instead of blowing
    up the poller.
    """
    text = str(record_id or '')
    return (1, int(text), '') if text.isdigit() else (0, 0, text)


class MetabaseRealTimePoller:
    """Real-time Metabase poller that pushes updates via WebSocket"""

    def __init__(self):
        self.session_token = None
        self.token_expiry = None
        self.last_known_records = {}  # Cache of last known records
        self.last_record_id = self._load_last_record_id()
        self.is_running = False
        self.polling_thread = None
        self.websocket_manager = None  # Will be set later
        self.record_count = 0

    def _load_last_record_id(self) -> Optional[str]:
        """Load the last processed record ID from cache"""
        try:
            if os.path.exists(LAST_RECORD_ID_FILE):
                with open(LAST_RECORD_ID_FILE, 'r') as f:
                    record_id = f.read().strip()
                    if record_id:
                        return record_id
        except Exception as e:
            logger.warning(f"Failed to load last record ID: {e}")
        return None

    def _save_last_record_id(self, record_id: str):
        """Save the last processed record ID to cache"""
        try:
            with open(LAST_RECORD_ID_FILE, 'w') as f:
                f.write(str(record_id))
        except Exception as e:
            logger.warning(f"Failed to save last record ID: {e}")

    def _get_metabase_session(self) -> str:
        """Get or refresh Metabase session token"""
        if self.session_token and self.token_expiry:
            if datetime.now() < self.token_expiry:
                return self.session_token

        url = f"{METABASE_URL}/api/session"
        try:
            response = requests.post(
                url,
                json={"username": METABASE_USERNAME, "password": METABASE_PASSWORD},
                timeout=10
            )
            response.raise_for_status()
            self.session_token = response.json()["id"]
            self.token_expiry = datetime.now() + timedelta(hours=12)
            logger.info("✅ Metabase session refreshed")
            return self.session_token
        except Exception as e:
            logger.error(f"Failed to get Metabase session: {e}")
            raise

    def _fetch_latest_records(self) -> List[Dict]:
        """Fetch the latest records from Metabase"""
        try:
            session_id = self._get_metabase_session()
            headers = {"X-Metabase-Session": session_id}

            url = f"{METABASE_URL}/api/card/{METABASE_CARD_ID}/query/json"
            response = requests.post(url, headers=headers, json={}, timeout=30)

            if response.status_code != 200:
                logger.error(f"Failed to fetch data: {response.status_code}")
                return []

            data = response.json()

            # Parse records
            rows = []
            if isinstance(data, dict) and "data" in data:
                rows = data["data"].get("rows", [])
            elif isinstance(data, list):
                rows = data

            if not rows:
                return []

            # Convert to dicts
            records = []
            for row in rows:
                if isinstance(row, dict):
                    records.append(row)
                elif isinstance(row, list) and len(row) >= 7:
                    records.append({
                        'ID': str(row[0]) if row[0] else '',
                        'Requesting Practitioner Name': str(row[1]) if len(row) > 1 and row[1] else '',
                        'Patient Name': str(row[2]) if len(row) > 2 and row[2] else 'Unknown',
                        'Patient Birthdate': str(row[3]) if len(row) > 3 and row[3] else '',
                        'Patient Contact Number': str(row[4]) if len(row) > 4 and row[4] else '',
                        'Patient Address City': str(row[5]) if len(row) > 5 and row[5] else '',
                        'Created Time': str(row[6]) if len(row) > 6 and row[6] else ''
                    })

            return records

        except Exception as e:
            logger.error(f"Error fetching records: {e}")
            return []

    def _detect_new_records(self, current_records: List[Dict]) -> List[Dict]:
        """Detect new records by comparing with last known state"""
        new_records = []

        if not current_records:
            return new_records

        if self.last_record_id is None:
            # First run - get the latest record
            if current_records:
                new_records = current_records[:1]
                logger.info(f"📋 First run: found {len(new_records)} record(s)")
        else:
            # Compare ids NUMERICALLY. These are auto-increment ids compared
            # with `>`, and a plain string comparison orders them
            # lexicographically -- so once ids reached two digits, "9" > "10"
            # was True and "100" > "99" was False. That both re-broadcast old
            # records and skipped genuinely new ones.
            last_key = _record_sort_key(self.last_record_id)
            for record in current_records:
                record_id = str(record.get('ID', ''))
                if not record_id:
                    continue
                if _record_sort_key(record_id) > last_key:
                    new_records.append(record)
                elif record_id == self.last_record_id:
                    break  # Stop checking once we hit the last known ID

        # Update the last_record_id to the highest id we just saw (the feed
        # is not guaranteed to be sorted, so take the max rather than [0]).
        if new_records:
            latest = max(
                (str(r.get('ID', '')) for r in new_records if r.get('ID')),
                key=_record_sort_key,
                default='',
            )
            if latest and (
                self.last_record_id is None
                or _record_sort_key(latest) > _record_sort_key(self.last_record_id)
            ):
                self.last_record_id = latest
                self._save_last_record_id(latest)
                logger.info(f"📌 Updated last_record_id to: {latest}")

        return new_records

    def _format_record_for_broadcast(self, record: Dict) -> Dict:
        """Format a record for WebSocket broadcast"""
        return {
            "id": str(record.get('ID', '')),
            "patient_name": record.get('Patient Name', 'Unknown'),
            "patient_address_city": record.get('Patient Address City', ''),
            "requesting_practitioner_name": record.get('Requesting Practitioner Name', ''),
            "patient_contact_number": record.get('Patient Contact Number', ''),
            "patient_birthdate": record.get('Patient Birthdate', ''),
            "metabase_created_time": record.get('Created Time', ''),
            "timestamp": datetime.now(timezone.utc).isoformat()
        }

    async def poll_and_broadcast(self):
        """Main polling loop - checks Metabase and broadcasts new records"""
        logger.info("🚀 Starting real-time Metabase poller")

        while self.is_running:
            try:
                # Fetch latest records
                records = self._fetch_latest_records()

                if records:
                    # Detect new records
                    new_records = self._detect_new_records(records)

                    if new_records:
                        logger.info(f"📋 Found {len(new_records)} new record(s)")

                        # Format for broadcast
                        formatted_records = [self._format_record_for_broadcast(r) for r in new_records]

                        # Broadcast via WebSocket
                        if self.websocket_manager:
                            await self.websocket_manager.broadcast_new_records(formatted_records)
                            logger.info(f"📢 Broadcasted {len(formatted_records)} new records via WebSocket")

                        # Also update local database
                        self._save_records_to_db(formatted_records)

                        self.record_count += len(formatted_records)
                else:
                    logger.debug("No records found in Metabase")

            except Exception as e:
                logger.error(f"Polling error: {e}")
                import traceback
                traceback.print_exc()

            # Wait before next poll
            await asyncio.sleep(POLL_INTERVAL_SECONDS)

    def _save_records_to_db(self, records: List[Dict]):
        """Save new records to MySQL database"""
        try:
            db = SessionLocal()
            inserted = 0

            for record in records:
                existing = db.query(DBHomeVisit).filter(DBHomeVisit.id == record['id']).first()
                if not existing:
                    new_visit = DBHomeVisit(
                        id=record['id'],
                        patient_name=record['patient_name'],
                        patient_address_city=record['patient_address_city'],
                        requesting_practitioner_name=record['requesting_practitioner_name'],
                        patient_contact_number=record['patient_contact_number'],
                        patient_birthdate=record['patient_birthdate'],
                        metabase_created_time=record['metabase_created_time'],
                        patient_status='New',
                        agent_status='Available'
                    )
                    db.add(new_visit)
                    inserted += 1

            if inserted > 0:
                db.commit()
                logger.info(f"✅ Saved {inserted} new records to database")

            db.close()

        except Exception as e:
            logger.error(f"Failed to save records to DB: {e}")

    def start(self, websocket_manager):
        """Start the polling thread"""
        if self.is_running:
            return

        self.websocket_manager = websocket_manager
        self.is_running = True

        # Create the loop for the worker thread, but do NOT bind it to the
        # current thread: start() is called from inside the server's own
        # running event loop, and asyncio.set_event_loop() there replaced
        # the main thread's loop reference with this unrelated one.
        # _run_polling_loop binds it on the worker thread where it belongs.
        loop = asyncio.new_event_loop()

        self.polling_thread = threading.Thread(
            target=self._run_polling_loop,
            args=(loop,),
            daemon=True
        )
        self.polling_thread.start()
        logger.info("✅ Real-time poller started")

    def _run_polling_loop(self, loop):
        """Run the polling loop in a thread"""
        asyncio.set_event_loop(loop)
        try:
            loop.run_until_complete(self.poll_and_broadcast())
        finally:
            # Without this, every stop/start cycle (which happens whenever
            # the last user disconnects and someone reconnects) leaked an
            # event loop and its selector file descriptors.
            loop.close()

    def stop(self):
        """Stop the polling thread"""
        self.is_running = False
        logger.info("🛑 Real-time poller stopped")


# ============ WEBSOCKET CONNECTION MANAGER ============

class ConnectionManager:
    def __init__(self):
        self.active_connections: Dict[int, Set[WebSocket]] = {}
        self.user_roles: Dict[int, str] = {}
        self.user_names: Dict[int, str] = {}
        self.user_full_names: Dict[int, str] = {}
        self._lock = asyncio.Lock()
        self.metabase_poller = MetabaseRealTimePoller()

    async def connect(self, websocket: WebSocket, user_id: int, user_name: str, user_role: str, full_name: str = None):
        async with self._lock:
            if user_id not in self.active_connections:
                self.active_connections[user_id] = set()
            self.active_connections[user_id].add(websocket)
            self.user_roles[user_id] = user_role
            self.user_names[user_id] = user_name
            self.user_full_names[user_id] = full_name or user_name

        logger.info(f"✅ User {user_name} (ID:{user_id}, Role:{user_role}) connected")
        await self.broadcast_user_count()

        # Start the poller if this is the first connection
        if len(self.active_connections) == 1:
            self.metabase_poller.start(self)
            logger.info("🚀 Started Metabase poller (first user connected)")

    def disconnect(self, websocket: WebSocket, user_id: int):
        if user_id in self.active_connections:
            self.active_connections[user_id].discard(websocket)
            if not self.active_connections[user_id]:
                del self.active_connections[user_id]
                if user_id in self.user_roles:
                    del self.user_roles[user_id]
                if user_id in self.user_names:
                    del self.user_names[user_id]
                if user_id in self.user_full_names:
                    del self.user_full_names[user_id]

        logger.info(f"❌ User {user_id} disconnected")

        # Stop the poller if no users are connected
        if len(self.active_connections) == 0:
            self.metabase_poller.stop()
            logger.info("🛑 Stopped Metabase poller (no users connected)")

    async def broadcast_to_all(self, message: dict, exclude_user_id: int = None):
        """Broadcast to all connected users"""
        message["timestamp"] = datetime.now(timezone.utc).isoformat()

        disconnected = []
        for user_id, connections in list(self.active_connections.items()):
            # `is not None`, not truthiness: user id 0 is a legitimate id
            # and would previously have been broadcast back to itself.
            if exclude_user_id is not None and user_id == exclude_user_id:
                continue

            for connection in list(connections):
                try:
                    await connection.send_json(message)
                except Exception as e:
                    logger.error(f"Failed to send to user {user_id}: {e}")
                    disconnected.append((user_id, connection))

        for user_id, connection in disconnected:
            self.disconnect(connection, user_id)

    async def broadcast_new_records(self, records: list):
        """Broadcast new records to all connected clients"""
        await self.broadcast_to_all({
            "type": "NEW_RECORDS",
            "data": {
                "records": records,
                "count": len(records),
                "instant": True,
                "source": "realtime_poller"
            }
        })
        logger.info(f"📢 Broadcasted {len(records)} new records to all clients")

    async def broadcast_visit_lock(self, visit_id: str, locked_by_id: int, locked_by_name: str, visit_data: dict = None):
        await self.broadcast_to_all({
            "type": "VISIT_LOCKED",
            "data": {
                "visit_id": visit_id,
                "locked_by_id": locked_by_id,
                "locked_by_name": locked_by_name,
                "visit_data": visit_data
            }
        }, exclude_user_id=locked_by_id)

    async def broadcast_visit_unlock(self, visit_id: str, unlocked_by_id: int):
        await self.broadcast_to_all({
            "type": "VISIT_UNLOCKED",
            "data": {
                "visit_id": visit_id,
                "unlocked_by_id": unlocked_by_id
            }
        }, exclude_user_id=unlocked_by_id)

    async def broadcast_visit_update(self, visit_id: str, updated_by_id: int, new_status: str, visit_data: dict = None):
        await self.broadcast_to_all({
            "type": "VISIT_UPDATED",
            "data": {
                "visit_id": visit_id,
                "updated_by_id": updated_by_id,
                "new_status": new_status,
                "visit_data": visit_data
            }
        }, exclude_user_id=updated_by_id)

    async def broadcast_user_count(self):
        online_users = []
        for user_id in self.active_connections.keys():
            online_users.append({
                "id": user_id,
                "name": self.user_names.get(user_id, "Unknown"),
                "full_name": self.user_full_names.get(user_id, self.user_names.get(user_id, "Unknown")),
                "role": self.user_roles.get(user_id, "agent")
            })

        total_connected = len(self.active_connections)

        await self.broadcast_to_all({
            "type": "USER_COUNT",
            "data": {
                "total_connected": total_connected,
                "users": online_users
            }
        })

        # Log the current online users
        logger.info(f"👥 Online users: {[u['full_name'] for u in online_users]}")

    def get_connection_count(self) -> int:
        return len(self.active_connections)

    def get_online_users(self) -> List[Dict]:
        """Get list of all online users"""
        online_users = []
        for user_id in self.active_connections.keys():
            online_users.append({
                "id": user_id,
                "name": self.user_names.get(user_id, "Unknown"),
                "full_name": self.user_full_names.get(user_id, self.user_names.get(user_id, "Unknown")),
                "role": self.user_roles.get(user_id, "agent")
            })
        return online_users


# ============ FASTAPI APP ============

def verify_token(token: str) -> Optional[dict]:
    """
    Verify JWT token, confirm the session hasn't been revoked/expired, and
    return the user's REAL identity/role from the database. Never trust
    client-supplied user_name/user_role for who someone is or what they can do.
    """
    try:
        payload = jwt.decode(
            token,
            SECRET_KEY,
            algorithms=[ALGORITHM],
            audience=settings.JWT_AUDIENCE,
            issuer=settings.JWT_ISSUER,
        )
        if payload.get("type") != "access":
            logger.warning("Rejected token: wrong type presented to websocket server")
            return None
        user_id = int(payload.get("sub"))
        session_token = payload.get("session_token")
        if not session_token:
            return None
        jti = payload.get("jti")
        if jti:
            from app.utils.cache import TokenCache
            if TokenCache.is_access_blacklisted(jti):
                return None
    except jwt.ExpiredSignatureError:
        return None
    except (jwt.InvalidTokenError, TypeError, ValueError) as e:
        logger.warning(f"Invalid token: {e}")
        return None

    db = SessionLocal()
    try:
        user_session = db.query(UserSession).filter(
            UserSession.session_token == session_token,
            UserSession.user_id == user_id,
            UserSession.is_revoked == False
        ).first()
        if not user_session or user_session.expires_at < datetime.now(timezone.utc).replace(tzinfo=None):
            return None

        user = db.query(User).filter(User.id == user_id, User.is_active == True).first()
        if not user:
            return None

        return {
            "user_id": user.id,
            "username": user.username,
            "full_name": user.full_name,
            "role": user.role.value,
        }
    finally:
        db.close()


def require_internal_secret(x_internal_secret: str = Header(None)):
    """
    Guards service-to-service endpoints (broadcast/polling control) that are
    not meant to be called directly by browsers. The main backend must send
    this header on every call it makes to this server.
    """
    # hmac.compare_digest, not `!=`: a plain string comparison short-circuits
    # on the first differing byte, which leaks the secret one character at a
    # time to anyone who can measure response times.
    if not INTERNAL_SERVICE_SECRET or not x_internal_secret:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or missing internal service secret")
    if not hmac.compare_digest(x_internal_secret, INTERNAL_SERVICE_SECRET):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or missing internal service secret")
    return True


manager = ConnectionManager()
app = FastAPI(title="Real-Time WebSocket Server")

# This server is only ever called by (a) authenticated browser clients over
# /ws, which carry their own JWT, and (b) the main backend's internal HTTP
# calls, which carry X-Internal-Secret. It should not need "*" CORS for
# regular browser fetch/XHR at all - only the /ws upgrade needs a lenient
# origin policy, and that connection is authenticated by JWT regardless.
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in settings.BACKEND_CORS_ORIGINS if o.strip()],
    allow_credentials=True,
    # This server exposes only GET status endpoints and internal POSTs; it
    # has no need to pre-authorise arbitrary verbs or headers.
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Internal-Secret"],
    max_age=600,
)


def _token_from_subprotocol(websocket: WebSocket):
    """
    Pull the access token out of the Sec-WebSocket-Protocol header.

    The browser WebSocket API cannot set arbitrary headers, so the usual
    way to carry a bearer token is as a subprotocol value. The client
    offers ["bearer", "<token>"]; we read the second entry and echo back
    only "bearer" on accept (echoing the token would put it in a response
    header).

    This exists because passing the token in the query string -- which is
    what this endpoint used to require -- writes a live credential into
    every access log, proxy log and browser history entry along the path.
    Returns (token, selected_subprotocol).
    """
    raw = websocket.headers.get("sec-websocket-protocol", "")
    offered = [part.strip() for part in raw.split(",") if part.strip()]
    if len(offered) >= 2 and offered[0].lower() == "bearer":
        return offered[1], offered[0]
    return None, None


@app.websocket("/ws")
async def websocket_endpoint(
    websocket: WebSocket,
    token: str = Query(None),
    user_id: int = Query(None),
    user_name: str = Query(None),
    user_role: str = Query(None),
    full_name: str = Query(None)
):
    """Main WebSocket endpoint with real-time Metabase polling"""

    logger.info("=" * 50)
    logger.info("WebSocket connection attempt")

    # Prefer the subprotocol-carried token; fall back to the query string
    # so an older cached frontend build keeps working during a rollout.
    subprotocol_token, selected_subprotocol = _token_from_subprotocol(websocket)
    if subprotocol_token:
        token = subprotocol_token
    elif token:
        logger.warning(
            "WebSocket authenticated via query-string token (deprecated - the "
            "credential ends up in access logs). Update the client to send "
            "the Sec-WebSocket-Protocol 'bearer' subprotocol."
        )

    authenticated_user_id = None
    authenticated_user_name = None
    authenticated_user_role = None
    authenticated_full_name = None

    # Authentication - a valid JWT is now always required.
    # BYPASS_JWT_VALIDATION only exists for local development and must never
    # be set to "true" outside a developer's own machine - it is intentionally
    # NOT a way to skip identity checks in production.
    if BYPASS_JWT_VALIDATION:
        authenticated_user_id = user_id or 1
        authenticated_user_name = user_name or f"User_{authenticated_user_id}"
        authenticated_user_role = user_role or "agent"
        authenticated_full_name = full_name or authenticated_user_name
        logger.warning(f"⚠️ BYPASS_JWT_VALIDATION is enabled: User {authenticated_user_id} ({authenticated_user_name})")
    else:
        if not token:
            logger.warning("❌ Connection rejected: no token provided")
            await websocket.close(code=1008, reason="Authentication token required")
            return

        payload = verify_token(token)
        if not payload:
            logger.warning("❌ Invalid token")
            await websocket.close(code=1008, reason="Invalid token")
            return

        # Identity comes from the verified token only - never trust the
        # client-supplied user_id/user_role query params for who someone is.
        authenticated_user_id = payload["user_id"]
        authenticated_user_name = payload.get("username") or user_name or f"User_{authenticated_user_id}"
        authenticated_user_role = payload.get("role") or user_role or "agent"
        authenticated_full_name = payload.get("full_name") or full_name or authenticated_user_name
        logger.info(f"✅ Authenticated: User {authenticated_user_id} ({authenticated_user_name})")

    # Echo back only the "bearer" marker, never the token itself.
    await websocket.accept(subprotocol=selected_subprotocol)
    await manager.connect(
        websocket,
        authenticated_user_id,
        authenticated_user_name,
        authenticated_user_role,
        authenticated_full_name
    )

    # Send welcome with current online users
    online_users = manager.get_online_users()
    await websocket.send_json({
        "type": "CONNECTED",
        "data": {
            "user_id": authenticated_user_id,
            "user_name": authenticated_user_name,
            "full_name": authenticated_full_name,
            "role": authenticated_user_role,
            "online_users": online_users,
            "total_online": len(online_users),
            "realtime_enabled": True,
            "poll_interval_seconds": POLL_INTERVAL_SECONDS,
            "timestamp": datetime.now(timezone.utc).isoformat()
        }
    })

    try:
        while True:
            data = await websocket.receive_text()
            try:
                message = json.loads(data)
                msg_type = message.get("type")

                if msg_type == "ping":
                    await websocket.send_json({
                        "type": "pong",
                        "data": {"timestamp": datetime.now(timezone.utc).isoformat()}
                    })

                elif msg_type == "get_online_users":
                    online_users = manager.get_online_users()
                    await websocket.send_json({
                        "type": "ONLINE_USERS",
                        "data": {
                            "users": online_users,
                            "total": len(online_users),
                            "timestamp": datetime.now(timezone.utc).isoformat()
                        }
                    })
                    logger.info(f"📡 Sent online users list to {authenticated_user_name}: {len(online_users)} users")

                elif msg_type == "subscribe_analytics":
                    await websocket.send_json({
                        "type": "SUBSCRIBED",
                        "data": {
                            "channel": "analytics",
                            "message": "You will receive real-time analytics updates"
                        }
                    })

                elif msg_type == "get_connected_users":
                    online_users = manager.get_online_users()
                    await websocket.send_json({
                        "type": "USER_COUNT",
                        "data": {
                            "users": online_users,
                            "total_connected": len(online_users),
                            "timestamp": datetime.now(timezone.utc).isoformat()
                        }
                    })

            except json.JSONDecodeError:
                logger.warning(f"Invalid JSON: {data}")

    except WebSocketDisconnect:
        logger.info(f"User {authenticated_user_id} disconnected")
    except Exception as e:
        logger.error(f"WebSocket error: {e}")
    finally:
        manager.disconnect(websocket, authenticated_user_id)
        await manager.broadcast_user_count()


@app.get("/health")
async def health_check():
    online_users = manager.get_online_users()
    return {
        "status": "healthy",
        "connections": manager.get_connection_count(),
        "online_users": online_users,
        "polling_active": manager.metabase_poller.is_running,
        "total_records_synced": manager.metabase_poller.record_count,
        "last_record_id": manager.metabase_poller.last_record_id,
        "poll_interval": POLL_INTERVAL_SECONDS,
        "timestamp": datetime.now(timezone.utc).isoformat()
    }


@app.get("/polling-status")
async def get_polling_status():
    return {
        "is_running": manager.metabase_poller.is_running,
        "record_count": manager.metabase_poller.record_count,
        "last_record_id": manager.metabase_poller.last_record_id,
        "poll_interval_seconds": POLL_INTERVAL_SECONDS,
        "timestamp": datetime.now(timezone.utc).isoformat()
    }


@app.get("/online-users")
async def get_online_users():
    """Get list of currently online users"""
    online_users = manager.get_online_users()
    return {
        "total": len(online_users),
        "users": online_users,
        "timestamp": datetime.now(timezone.utc).isoformat()
    }


@app.post("/polling/start")
async def start_polling(_: bool = Depends(require_internal_secret)):
    if not manager.metabase_poller.is_running:
        manager.metabase_poller.start(manager)
        return {"status": "started", "message": "Polling started"}
    return {"status": "already_running", "message": "Polling already running"}


@app.post("/polling/stop")
async def stop_polling(_: bool = Depends(require_internal_secret)):
    if manager.metabase_poller.is_running:
        manager.metabase_poller.stop()
        return {"status": "stopped", "message": "Polling stopped"}
    return {"status": "already_stopped", "message": "Polling already stopped"}


# ============ FIXED BROADCAST ENDPOINTS ============

@app.post("/broadcast")
async def broadcast_endpoint(request: BroadcastRequest, _: bool = Depends(require_internal_secret)):
    """
    HTTP endpoint to broadcast messages to WebSocket clients.
    Expects JSON body with 'type', 'data', and optional 'exclude_user_id'.
    """
    try:
        await manager.broadcast_to_all({
            "type": request.type,
            "data": request.data
        }, exclude_user_id=request.exclude_user_id)

        return {
            "success": True,
            "message": f"Broadcast sent: {request.type}",
            "timestamp": datetime.now(timezone.utc).isoformat()
        }
    except Exception as e:
        logger.error(f"Broadcast error: {e}")
        return {
            "success": False,
            "message": f"Failed to broadcast: {str(e)}",
            "timestamp": datetime.now(timezone.utc).isoformat()
        }


class NewRecordsRequest(BaseModel):
    """Payload the main backend sends after a Metabase sync finds new rows."""
    records: List[dict]


@app.post("/broadcast/new-records")
async def broadcast_new_records_endpoint(
    request: NewRecordsRequest,
    _: bool = Depends(require_internal_secret),
):
    """
    Push newly synced Metabase records to every connected client.

    app/routers/metabase.py has always POSTed here after a sync, but this
    route did not exist -- so every "N new patients" notification from the
    backend's sync path 404'd and clients only ever learned about new rows
    via this server's own poller.
    """
    try:
        if not request.records:
            return {"success": True, "message": "No records to broadcast", "count": 0}

        await manager.broadcast_new_records(request.records)
        return {
            "success": True,
            "message": f"Broadcast {len(request.records)} new record(s)",
            "count": len(request.records),
            "timestamp": datetime.now(timezone.utc).isoformat()
        }
    except Exception as e:
        logger.error(f"New-records broadcast error: {e}")
        return {
            "success": False,
            "message": f"Failed to broadcast new records: {str(e)}",
            "timestamp": datetime.now(timezone.utc).isoformat()
        }


@app.post("/broadcast/analytics")
async def broadcast_analytics(request: BroadcastAnalyticsRequest, _: bool = Depends(require_internal_secret)):
    """
    HTTP endpoint to broadcast analytics updates to WebSocket clients.
    Expects JSON body with 'metrics' and optional 'exclude_user_id'.
    """
    try:
        await manager.broadcast_to_all({
            "type": "ANALYTICS_UPDATE",
            "data": request.metrics
        }, exclude_user_id=request.exclude_user_id)

        return {
            "success": True,
            "message": "Analytics broadcast sent",
            "timestamp": datetime.now(timezone.utc).isoformat()
        }
    except Exception as e:
        logger.error(f"Analytics broadcast error: {e}")
        return {
            "success": False,
            "message": f"Failed to broadcast analytics: {str(e)}",
            "timestamp": datetime.now(timezone.utc).isoformat()
        }


@app.post("/broadcast/visit-lock")
async def broadcast_visit_lock_endpoint(
    visit_id: str,
    locked_by_id: int,
    locked_by_name: str,
    visit_data: Optional[dict] = None,
    exclude_user_id: Optional[int] = None,
    _: bool = Depends(require_internal_secret)
):
    """
    Broadcast a visit lock event.
    """
    try:
        await manager.broadcast_visit_lock(visit_id, locked_by_id, locked_by_name, visit_data)
        return {
            "success": True,
            "message": f"Visit lock broadcast sent for {visit_id}",
            "timestamp": datetime.now(timezone.utc).isoformat()
        }
    except Exception as e:
        logger.error(f"Visit lock broadcast error: {e}")
        return {
            "success": False,
            "message": f"Failed to broadcast visit lock: {str(e)}",
            "timestamp": datetime.now(timezone.utc).isoformat()
        }


@app.post("/broadcast/visit-unlock")
async def broadcast_visit_unlock_endpoint(
    visit_id: str,
    unlocked_by_id: int,
    exclude_user_id: Optional[int] = None,
    _: bool = Depends(require_internal_secret)
):
    """
    Broadcast a visit unlock event.
    """
    try:
        await manager.broadcast_visit_unlock(visit_id, unlocked_by_id)
        return {
            "success": True,
            "message": f"Visit unlock broadcast sent for {visit_id}",
            "timestamp": datetime.now(timezone.utc).isoformat()
        }
    except Exception as e:
        logger.error(f"Visit unlock broadcast error: {e}")
        return {
            "success": False,
            "message": f"Failed to broadcast visit unlock: {str(e)}",
            "timestamp": datetime.now(timezone.utc).isoformat()
        }


@app.post("/broadcast/visit-update")
async def broadcast_visit_update_endpoint(
    visit_id: str,
    updated_by_id: int,
    new_status: str,
    visit_data: Optional[dict] = None,
    exclude_user_id: Optional[int] = None,
    _: bool = Depends(require_internal_secret)
):
    """
    Broadcast a visit update event.
    """
    try:
        await manager.broadcast_visit_update(visit_id, updated_by_id, new_status, visit_data)
        return {
            "success": True,
            "message": f"Visit update broadcast sent for {visit_id}: {new_status}",
            "timestamp": datetime.now(timezone.utc).isoformat()
        }
    except Exception as e:
        logger.error(f"Visit update broadcast error: {e}")
        return {
            "success": False,
            "message": f"Failed to broadcast visit update: {str(e)}",
            "timestamp": datetime.now(timezone.utc).isoformat()
        }


# ============ RUN SERVER ============

if __name__ == "__main__":
    print("\n" + "=" * 70)
    print("🚀 REAL-TIME WEBSOCKET SERVER WITH METABASE POLLING")
    print("=" * 70)
    print(f"📡 Polling Interval: {POLL_INTERVAL_SECONDS} seconds")
    print(f"🔑 JWT Validation: {'DISABLED' if BYPASS_JWT_VALIDATION else 'ENABLED'}")
    print("📍 WebSocket: ws://localhost:8001/ws?token=YOUR_JWT_TOKEN")
    print("📍 Health Check: http://localhost:8001/health")
    print("📍 Polling Status: http://localhost:8001/polling-status")
    print("📍 Online Users: http://localhost:8001/online-users")
    print("📍 Broadcast: POST http://localhost:8001/broadcast (JSON body)")
    print("=" * 70 + "\n")

    # Host/port were hardcoded; the rest of the codebase already reaches
    # this server through WEBSOCKET_SERVER_URL, so let deployment override
    # the bind address too.
    uvicorn.run(
        app,
        host=os.getenv("WEBSOCKET_HOST", "0.0.0.0"),
        port=int(os.getenv("WEBSOCKET_PORT", "8001")),
        log_level=os.getenv("WEBSOCKET_LOG_LEVEL", "info"),
    )
