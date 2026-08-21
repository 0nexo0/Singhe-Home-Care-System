# backend/app/websocket_manager.py - COMPLETE WORKING VERSION
from fastapi import WebSocket
from typing import Dict, Set
import logging
from datetime import datetime
import asyncio

logger = logging.getLogger(__name__)


class ConnectionManager:
    def __init__(self):
        self.active_connections: Dict[int, Set[WebSocket]] = {}
        self._lock = asyncio.Lock()

    async def connect(self, websocket: WebSocket, user_id: int):
        async with self._lock:
            if user_id not in self.active_connections:
                self.active_connections[user_id] = set()
            self.active_connections[user_id].add(websocket)
        logger.info(f"✅ User {user_id} connected. Total users: {len(self.active_connections)}")
        await self.broadcast_connection_status()

    def disconnect(self, websocket: WebSocket, user_id: int):
        if user_id in self.active_connections:
            self.active_connections[user_id].discard(websocket)
            if not self.active_connections[user_id]:
                del self.active_connections[user_id]
        logger.info(f"❌ User {user_id} disconnected. Total users: {len(self.active_connections)}")

    async def broadcast_to_all(self, message: dict, exclude_user_id: int = None):
        """Broadcast message to all connected users except the excluded one"""
        disconnected_users = []

        for user_id, connections in list(self.active_connections.items()):
            # `is not None`, not truthiness: user id 0 is a valid id and
            # would otherwise have received its own broadcast back.
            if exclude_user_id is not None and user_id == exclude_user_id:
                continue

            for connection in list(connections):
                try:
                    await connection.send_json(message)
                except Exception as e:
                    logger.error(f"Failed to send to user {user_id}: {e}")
                    disconnected_users.append((user_id, connection))

        # Clean up disconnected connections
        for user_id, connection in disconnected_users:
            self.disconnect(connection, user_id)

    async def broadcast_visit_lock(self, visit_id: str, locked_by_id: int, locked_by_name: str, visit_data: dict = None):
        """Broadcast visit lock event to all users except the locker"""
        message = {
            "type": "VISIT_LOCKED",
            "data": {
                "visit_id": visit_id,
                "locked_by_id": locked_by_id,
                "locked_by_name": locked_by_name,
                "visit_data": visit_data,  # Include full visit data for immediate update
                "timestamp": datetime.utcnow().isoformat()
            }
        }
        await self.broadcast_to_all(message, exclude_user_id=locked_by_id)
        logger.info(f"📢 Broadcasted lock for {visit_id} by {locked_by_name} to {len(self.active_connections)} users")

    async def broadcast_visit_unlock(self, visit_id: str, unlocked_by_id: int):
        """Broadcast visit unlock event to all users except the unlocker"""
        message = {
            "type": "VISIT_UNLOCKED",
            "data": {
                "visit_id": visit_id,
                "unlocked_by_id": unlocked_by_id,
                "timestamp": datetime.utcnow().isoformat()
            }
        }
        await self.broadcast_to_all(message, exclude_user_id=unlocked_by_id)
        logger.info(f"📢 Broadcasted unlock for {visit_id}")

    async def broadcast_visit_update(self, visit_id: str, updated_by_id: int, new_status: str, visit_data: dict = None):
        """Broadcast visit update event to all users except the updater"""
        message = {
            "type": "VISIT_UPDATED",
            "data": {
                "visit_id": visit_id,
                "updated_by_id": updated_by_id,
                "new_status": new_status,
                "visit_data": visit_data,
                "timestamp": datetime.utcnow().isoformat()
            }
        }
        await self.broadcast_to_all(message, exclude_user_id=updated_by_id)
        logger.info(f"📢 Broadcasted update for {visit_id} to {new_status}")

    async def broadcast_connection_status(self):
        """Broadcast current connection count to all users"""
        message = {
            "type": "CONNECTION_STATUS",
            "data": {
                "total_connections": self.get_connection_count(),
                "connected_users": list(self.active_connections.keys()),
                "timestamp": datetime.utcnow().isoformat()
            }
        }
        await self.broadcast_to_all(message)

    def get_connection_count(self) -> int:
        return sum(len(connections) for connections in self.active_connections.values())


# Create a single global instance
manager = ConnectionManager()