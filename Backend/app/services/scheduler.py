import threading
import logging
from datetime import datetime
from typing import Optional
import sys
import os

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.routers.metabase import sync_metabase_to_mysql
from app.database import SessionLocal

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


class MetabaseSyncScheduler:
    """Background scheduler for automatic Metabase sync"""

    def __init__(self, interval_minutes: int = 1):
        self.interval_seconds = interval_minutes * 60
        self.running = False
        self.thread: Optional[threading.Thread] = None
        self.last_sync_time: Optional[datetime] = None
        self.last_sync_result: Optional[dict] = None
        self.webhook_triggered = False
        # An Event, not time.sleep(): stop() can wake the worker
        # immediately instead of waiting out the rest of the interval.
        self._stop_event = threading.Event()

    def _sync_job(self):
        """Run sync in background"""
        while self.running:
            try:
                logger.info(f"🔄 Running automatic Metabase sync at {datetime.now()}")

                # Create a new database session for this sync
                db = SessionLocal()
                try:
                    # Pass is_webhook=False for scheduled syncs
                    result = sync_metabase_to_mysql(db, broadcast=True, is_webhook=False)
                    self.last_sync_time = datetime.now()
                    self.last_sync_result = result

                    if result.get('inserted', 0) > 0:
                        logger.info(f"✅ Auto-sync completed: {result.get('inserted')} new records inserted")
                    elif result.get('updated', 0) > 0:
                        logger.info(f"✅ Auto-sync completed: {result.get('updated')} records updated")
                    else:
                        logger.info(f"ℹ️ Auto-sync completed: No changes detected")

                except Exception as e:
                    logger.error(f"❌ Auto-sync failed: {e}")
                    self.last_sync_result = {"error": str(e)}
                finally:
                    db.close()

            except Exception as e:
                logger.error(f"❌ Auto-sync error: {e}")

            # Wait for the next interval, but wake up straight away if
            # stop() is called. The old time.sleep() meant a shutdown
            # arriving one second into a 60-second interval still left the
            # thread parked for 59 more -- past stop()'s join(timeout=10),
            # so shutdown logged "stopped" while the thread was still
            # running and could fire one more sync on the way out.
            if self._stop_event.wait(self.interval_seconds):
                break
            logger.info(f"⏰ Next sync in {self.interval_seconds // 60} minutes")

    def start(self):
        """Start the background scheduler"""
        if self.running:
            logger.warning("Scheduler is already running")
            return

        self.running = True
        self._stop_event.clear()
        self.thread = threading.Thread(target=self._sync_job, daemon=True)
        self.thread.start()
        logger.info(f"🚀 Metabase auto-sync scheduler started (interval: {self.interval_seconds // 60} minutes)")

    def stop(self):
        """Stop the background scheduler"""
        if not self.running:
            return
        self.running = False
        self._stop_event.set()
        if self.thread:
            self.thread.join(timeout=10)
            if self.thread.is_alive():
                logger.warning("Scheduler thread did not stop within 10s")
        self.thread = None
        logger.info("🛑 Metabase auto-sync scheduler stopped")

    def trigger_webhook_sync(self):
        """Trigger a sync via webhook (instant)"""
        self.webhook_triggered = True
        logger.info("⚡ Webhook triggered sync - running immediately")

        db = SessionLocal()
        try:
            result = sync_metabase_to_mysql(db, broadcast=True, is_webhook=True)
            self.last_sync_time = datetime.now()
            self.last_sync_result = result
            return result
        except Exception as e:
            logger.error(f"Webhook sync failed: {e}")
            return {"error": str(e)}
        finally:
            db.close()
            self.webhook_triggered = False

    def get_status(self):
        """Get scheduler status"""
        return {
            "running": self.running,
            "interval_minutes": self.interval_seconds // 60,
            "last_sync_time": self.last_sync_time.isoformat() if self.last_sync_time else None,
            "last_sync_result": self.last_sync_result,
            "webhook_triggered": self.webhook_triggered
        }


# Global scheduler instance
_scheduler = None


def get_scheduler():
    """Get or create global scheduler instance"""
    global _scheduler
    if _scheduler is None:
        # SYNC_INTERVAL_MINUTES is set in .env but the interval was
        # hardcoded to 1, so changing it there had no effect.
        try:
            interval = max(1, int(os.getenv("SYNC_INTERVAL_MINUTES", "1")))
        except ValueError:
            interval = 1
        _scheduler = MetabaseSyncScheduler(interval_minutes=interval)
    return _scheduler


def start_scheduler():
    """Start the scheduler (called from main.py)"""
    scheduler = get_scheduler()
    scheduler.start()


def stop_scheduler():
    """Stop the scheduler (called from main.py)"""
    scheduler = get_scheduler()
    scheduler.stop()


def trigger_webhook_sync():
    """Trigger an immediate sync via webhook"""
    scheduler = get_scheduler()
    return scheduler.trigger_webhook_sync()