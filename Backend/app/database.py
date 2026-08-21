# backend/app/database.py
from sqlalchemy import create_engine, Column, Integer, String, DateTime, Boolean, Enum, Text, Index
from sqlalchemy.ext.declarative import declarative_base
from sqlalchemy.orm import sessionmaker
from datetime import datetime
import enum
import logging

from app.config import settings

# Setup logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

# Database URL
DATABASE_URL = settings.DATABASE_URL

# Create engine
engine = create_engine(
    DATABASE_URL,
    pool_pre_ping=True,
    pool_recycle=3600,
    echo=False,
    pool_size=10,
    max_overflow=20
)

# Test connection
try:
    with engine.connect() as conn:
        logger.info("Database connection successful")
except Exception as e:
    logger.error(f"Database connection failed: {e}")
    raise

# Create session factory
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

# Dependency to get DB session
def get_db():
    """Dependency function to get database session"""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()

Base = declarative_base()

# Enums
class UserRole(enum.Enum):
    ADMIN = "admin"
    MARKETING_AGENT = "marketing_agent"
    AGENT = "agent"


# ==================== USER MODEL ====================
class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True)
    username = Column(String(100), unique=True, index=True, nullable=False)
    first_name = Column(String(100), nullable=False)
    last_name = Column(String(100), nullable=False)
    epf_no = Column(String(50), unique=True, nullable=False)
    hashed_password = Column(String(255), nullable=False)
    role = Column(Enum(UserRole), nullable=False, default=UserRole.AGENT)
    is_active = Column(Boolean, default=True)
    is_verified = Column(Boolean, default=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
    last_login = Column(DateTime, nullable=True)

    @property
    def full_name(self):
        """Get full name from first and last name"""
        return f"{self.first_name} {self.last_name}"

    # EMAIL PROPERTY REMOVED - No longer needed
    # @property
    # def email(self):
    #     return f"{self.username}@homevisit.com"

    def __repr__(self):
        return f"<User(id={self.id}, username={self.username}, role={self.role.value})>"


# ==================== USER SESSION MODEL ====================
class UserSession(Base):
    __tablename__ = "user_sessions"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, nullable=False, index=True)
    session_token = Column(String(255), unique=True, nullable=False, index=True)
    ip_address = Column(String(45))
    user_agent = Column(String(255))
    expires_at = Column(DateTime, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow)
    is_revoked = Column(Boolean, default=False)

    def __repr__(self):
        return f"<UserSession(id={self.id}, user_id={self.user_id}, expires_at={self.expires_at})>"


# ==================== REFRESH TOKEN MODEL ====================
class RefreshToken(Base):
    """
    Durable, DB-backed record of every refresh token issued, mirroring what
    the in-memory/Redis cache tracks. The cache is the fast path for normal
    validation; this table is the source of truth if the cache is cold
    (process restart) and gives an auditable history of each rotation chain.

    We never store the raw refresh token -- only a SHA-256 hash of its jti,
    so a DB leak alone can't be used to replay a token.
    """
    __tablename__ = "refresh_tokens"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, nullable=False, index=True)
    jti_hash = Column(String(64), unique=True, nullable=False, index=True)
    family_id = Column(String(64), nullable=False, index=True)
    # jti_hash of the token this one was rotated from, if any (audit trail)
    rotated_from_hash = Column(String(64), nullable=True)
    ip_address = Column(String(45))
    user_agent = Column(String(255))
    expires_at = Column(DateTime, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow)
    is_used = Column(Boolean, default=False)      # consumed by a rotation
    is_revoked = Column(Boolean, default=False)   # family-revoked (theft response) or logout

    def __repr__(self):
        return f"<RefreshToken(id={self.id}, user_id={self.user_id}, family_id={self.family_id})>"


# ==================== AUDIT LOG MODEL ====================
class AuditLog(Base):
    __tablename__ = "audit_logs"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, nullable=False, index=True)
    username = Column(String(100), nullable=False)
    user_role = Column(String(50), nullable=False)
    action = Column(String(100), nullable=False, index=True)
    entity_type = Column(String(50), nullable=True)
    entity_id = Column(String(100), nullable=True)
    old_value = Column(Text, nullable=True)
    new_value = Column(Text, nullable=True)
    details = Column(Text, nullable=True)
    changes = Column(Text, nullable=True)
    audit_metadata = Column(Text, nullable=True)
    severity = Column(String(20), default="INFO")
    ip_address = Column(String(45), nullable=True)
    user_agent = Column(String(255), nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False, index=True)

    def __repr__(self):
        return f"<AuditLog(id={self.id}, action={self.action}, user={self.username}, severity={self.severity})>"


# ==================== HOME VISIT MODEL ====================
class DBHomeVisit(Base):
    __tablename__ = "home_visits"

    id = Column(String(50), primary_key=True, index=True)
    requesting_practitioner_name = Column(String(255), nullable=True)
    patient_name = Column(String(255), nullable=False, default="Unknown")
    patient_birthdate = Column(String(100), nullable=True)
    patient_contact_number = Column(String(50), nullable=True)
    patient_address_city = Column(String(100), nullable=True)
    metabase_created_time = Column(String(100), nullable=True)

    patient_status = Column(Enum('New', 'Pending Followup', 'Completed', 'Unreachable', 'Line Busy'), default='New', nullable=False)
    agent_status = Column(Enum('Available', 'Ongoing', 'Locked Out'), default='Available', nullable=False)
    locked_by_agent_id = Column(Integer, nullable=True)
    locked_at = Column(DateTime, nullable=True)

    # ===== AGENT COMPLETION TRACKING FIELDS =====
    completed_by_agent_id = Column(Integer, nullable=True, comment="Agent who marked this as Completed")
    completed_at = Column(DateTime, nullable=True, comment="When the visit was marked as Completed")
    assigned_to_agent_id = Column(Integer, nullable=True, comment="Agent assigned to this visit")
    # ====================================================

    remarks = Column(Text, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    # Indexes for better performance
    __table_args__ = (
        Index('idx_patient_name', 'patient_name'),
        Index('idx_patient_status', 'patient_status'),
        Index('idx_agent_status', 'agent_status'),
        Index('idx_metabase_created_time', 'metabase_created_time'),
        Index('idx_locked_by_agent', 'locked_by_agent_id'),
        Index('idx_completed_by_agent', 'completed_by_agent_id'),
        Index('idx_assigned_to_agent', 'assigned_to_agent_id'),
        Index('idx_patient_city', 'patient_address_city'),
        Index('idx_locked_at', 'locked_at'),
        Index('idx_completed_at', 'completed_at'),
    )

    def __repr__(self):
        return f"<DBHomeVisit(id={self.id}, patient={self.patient_name}, status={self.patient_status}, agent_status={self.agent_status})>"


# ==================== INIT DATABASE ====================

def init_db():
    """Initialize database tables"""
    try:
        Base.metadata.create_all(bind=engine)
        logger.info("Database tables created successfully")
        create_default_admin()
        logger.info("Database initialization completed successfully!")
    except Exception as e:
        logger.error(f"Error creating tables: {e}")
        import traceback
        traceback.print_exc()
        raise


def create_default_admin():
    """Create default admin user if no users exist"""
    import os
    import secrets

    from app.utils.security import get_password_hash

    db = SessionLocal()
    try:
        user_count = db.query(User).count()
        if user_count == 0:
            # The bootstrap password used to be the literal string
            # "Admin123", hardcoded here AND published in README.md, so
            # every deployment that ever ran this shipped with a publicly
            # known admin credential. It also fails this application's own
            # password policy (no special character, too short).
            #
            # Now: use DEFAULT_ADMIN_PASSWORD if the operator set one,
            # otherwise generate a random password and print it exactly
            # once. There is no fixed value left to look up.
            env_password = os.getenv("DEFAULT_ADMIN_PASSWORD")
            generated = not env_password
            simple_password = env_password or (secrets.token_urlsafe(18) + "aA1!")
            hashed_pwd = get_password_hash(simple_password)

            admin_user = User(
                username="admin",
                first_name="System",
                last_name="Administrator",
                epf_no="ADMIN001",
                hashed_password=hashed_pwd,
                role=UserRole.ADMIN,
                is_active=True,
                is_verified=True
            )
            db.add(admin_user)
            db.commit()

            print("\n" + "="*70)
            print("✅ DEFAULT ADMIN USER CREATED SUCCESSFULLY!")
            print("👤 Username: admin")
            if generated:
                print(f"🔑 Password: {simple_password}")
                print("     ^ RANDOMLY GENERATED, shown once and stored nowhere.")
                print("       Copy it now - it can only be reset, never recovered.")
            else:
                print("🔑 Password: (from DEFAULT_ADMIN_PASSWORD)")
            print("📛 Full Name: System Administrator")
            print("🆔 EPF No: ADMIN001")
            print("⚠️  CHANGE THIS PASSWORD AFTER FIRST LOGIN!")
            print("="*70 + "\n")

            logger.info("Default admin user created successfully")
    except Exception as e:
        logger.error(f"Error creating default admin: {e}")
        import traceback
        traceback.print_exc()
    finally:
        db.close()


# ==================== MIGRATION FUNCTIONS ====================

def migrate_add_completion_fields():
    """
    Add completion tracking fields to home_visits table
    This is a safe migration that checks if columns already exist
    """
    from sqlalchemy import text

    logger.info("🔄 Checking for completion tracking fields...")

    with engine.connect() as conn:
        # Check if columns exist
        result = conn.execute(text("""
            SELECT COLUMN_NAME
            FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_NAME = 'home_visits'
            AND COLUMN_NAME IN ('completed_by_agent_id', 'completed_at', 'assigned_to_agent_id')
        """))

        existing_columns = [row[0] for row in result]

        if 'completed_by_agent_id' not in existing_columns:
            logger.info("Adding completed_by_agent_id column...")
            conn.execute(text("""
                ALTER TABLE `home_visits`
                ADD COLUMN `completed_by_agent_id` INT(11) NULL DEFAULT NULL
                COMMENT 'Agent who marked this as Completed'
                AFTER `locked_at`
            """))
            conn.commit()
            logger.info("✅ Added completed_by_agent_id")

        if 'completed_at' not in existing_columns:
            logger.info("Adding completed_at column...")
            conn.execute(text("""
                ALTER TABLE `home_visits`
                ADD COLUMN `completed_at` DATETIME NULL DEFAULT NULL
                COMMENT 'When the visit was marked as Completed'
                AFTER `completed_by_agent_id`
            """))
            conn.commit()
            logger.info("✅ Added completed_at")

        if 'assigned_to_agent_id' not in existing_columns:
            logger.info("Adding assigned_to_agent_id column...")
            conn.execute(text("""
                ALTER TABLE `home_visits`
                ADD COLUMN `assigned_to_agent_id` INT(11) NULL DEFAULT NULL
                COMMENT 'Agent assigned to this visit'
                AFTER `completed_at`
            """))
            conn.commit()
            logger.info("✅ Added assigned_to_agent_id")

        # Add indexes if they don't exist
        result = conn.execute(text("""
            SELECT INDEX_NAME
            FROM INFORMATION_SCHEMA.STATISTICS
            WHERE TABLE_NAME = 'home_visits'
            AND INDEX_NAME IN ('idx_completed_by_agent', 'idx_assigned_to_agent')
        """))

        existing_indexes = [row[0] for row in result]

        if 'idx_completed_by_agent' not in existing_indexes:
            logger.info("Adding idx_completed_by_agent index...")
            conn.execute(text("""
                ALTER TABLE `home_visits`
                ADD INDEX `idx_completed_by_agent` (`completed_by_agent_id`)
            """))
            conn.commit()
            logger.info("✅ Added idx_completed_by_agent")

        if 'idx_assigned_to_agent' not in existing_indexes:
            logger.info("Adding idx_assigned_to_agent index...")
            conn.execute(text("""
                ALTER TABLE `home_visits`
                ADD INDEX `idx_assigned_to_agent` (`assigned_to_agent_id`)
            """))
            conn.commit()
            logger.info("✅ Added idx_assigned_to_agent")

        logger.info("✅ Migration completed successfully!")


def migrate_remove_email_column():
    """
    Remove email column from users table if it exists
    """
    from sqlalchemy import text

    logger.info("🔄 Checking for email column in users table...")

    with engine.connect() as conn:
        # Check if email column exists
        result = conn.execute(text("""
            SELECT COLUMN_NAME
            FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_NAME = 'users'
            AND COLUMN_NAME = 'email'
        """))

        email_exists = result.first() is not None

        if email_exists:
            logger.info("Removing email column from users table...")
            conn.execute(text("""
                ALTER TABLE `users` DROP COLUMN `email`
            """))
            conn.commit()
            logger.info("✅ Email column removed successfully!")
        else:
            logger.info("ℹ️ Email column does not exist in users table")


def migrate_all():
    """Run all migrations in sequence"""
    logger.info("="*60)
    logger.info("🚀 Starting database migrations...")
    logger.info("="*60)

    # First, remove email column if it exists
    migrate_remove_email_column()

    # Then add completion fields
    migrate_add_completion_fields()

    logger.info("="*60)
    logger.info("✅ All migrations completed successfully!")
    logger.info("="*60)


# ==================== INITIALIZE DATABASE ====================

# Initialize database when module loads
init_db()

# Run all migrations
if __name__ == "__main__":
    migrate_all()