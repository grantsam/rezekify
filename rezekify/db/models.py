"""SQLAlchemy database models for rezekify."""

from datetime import datetime, timezone
from decimal import Decimal
from enum import Enum
import uuid

from sqlalchemy import (
    BigInteger, Boolean, Column, Date, DateTime,
    Enum as SQLEnum, ForeignKey, Index, Integer, Numeric, String, Text,
    UniqueConstraint, text,
)
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.orm import declarative_base, relationship
from sqlalchemy.types import TypeDecorator, CHAR

Base = declarative_base()


class GUID(TypeDecorator):
    """Platform-independent GUID/UUID type.
    Uses PostgreSQL's native UUID type, otherwise uses CHAR(36).
    """
    impl = CHAR
    cache_ok = True

    def load_dialect_impl(self, dialect):
        if dialect.name == "postgresql":
            return dialect.type_descriptor(PGUUID(as_uuid=True))
        else:
            return dialect.type_descriptor(CHAR(36))

    def process_bind_param(self, value, dialect):
        if value is None:
            return value
        elif dialect.name == "postgresql":
            return value if isinstance(value, uuid.UUID) else uuid.UUID(str(value))
        else:
            return str(value)

    def process_result_value(self, value, dialect):
        if value is None:
            return value
        if not isinstance(value, uuid.UUID):
            return uuid.UUID(str(value))
        return value


class AccountType(str, Enum):
    CASH = "CASH"
    BANK = "BANK"
    EWALLET = "EWALLET"
    LIABILITY = "LIABILITY"


class CategoryType(str, Enum):
    EXPENSE = "EXPENSE"
    INCOME = "INCOME"


class EntryType(str, Enum):
    DEBIT = "DEBIT"
    CREDIT = "CREDIT"


class VaultType(str, Enum):
    SAVINGS = "SAVINGS"
    FIXED_BILL = "FIXED_BILL"


class DraftStatus(str, Enum):
    PENDING = "PENDING"
    CONFIRMED = "CONFIRMED"
    CANCELLED = "CANCELLED"


class AIProvider(str, Enum):
    SYSTEM = "SYSTEM"
    CUSTOM = "CUSTOM"


class AIProtocol(str, Enum):
    OPENAI = "OPENAI"
    ANTHROPIC = "ANTHROPIC"


class SharedAIProtocol(str, Enum):
    OPENAI = "OPENAI"
    ANTHROPIC = "ANTHROPIC"
    GEMINI = "GEMINI"


def utc_now():
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"
    id = Column(GUID, primary_key=True, default=uuid.uuid4)
    email = Column(String(255), unique=True, nullable=False, index=True)
    password_hash = Column(String(255), nullable=True)
    google_sub = Column(String(255), unique=True, nullable=True, index=True)
    full_name = Column(String(100), nullable=False)
    telegram_chat_id = Column(BigInteger, unique=True, nullable=True, index=True)
    telegram_pairing_code = Column(String(32), unique=True, nullable=True, index=True)
    pairing_code_expires_at = Column(DateTime(timezone=True), nullable=True)
    monthly_cycle_day = Column(Integer, nullable=False, default=1)
    safe_runway_threshold = Column(Numeric(15, 2), nullable=False, default=Decimal("30000.00"))
    currency = Column(String(3), nullable=False, default="IDR")
    password_reset_otp_hash = Column(String(255), nullable=True)
    password_reset_expires_at = Column(DateTime(timezone=True), nullable=True)
    password_reset_attempts = Column(Integer, nullable=False, default=0)
    is_admin = Column(Boolean, nullable=False, default=False)
    custom_daily_ai_limit = Column(Integer, nullable=True)
    token_version = Column(Integer, nullable=False, default=0)
    created_at = Column(DateTime(timezone=True), default=utc_now)

    accounts = relationship("Account", back_populates="user", cascade="all, delete-orphan")
    vaults = relationship("Vault", back_populates="user", cascade="all, delete-orphan")
    transactions = relationship("Transaction", back_populates="user", cascade="all, delete-orphan")
    categories = relationship("Category", back_populates="user", cascade="all, delete-orphan")
    settings = relationship(
        "UserSettings",
        back_populates="user",
        uselist=False,
        cascade="all, delete-orphan",
    )
    chat_messages = relationship("ChatMessage", back_populates="user", cascade="all, delete-orphan")


class Account(Base):
    __tablename__ = "accounts"
    id = Column(GUID, primary_key=True, default=uuid.uuid4)
    user_id = Column(GUID, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    name = Column(String(100), nullable=False)
    account_type = Column(SQLEnum(AccountType, native_enum=False), nullable=False)
    current_balance = Column(Numeric(15, 2), nullable=False, default=Decimal("0.00"))
    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime(timezone=True), default=utc_now)

    user = relationship("User", back_populates="accounts")


class Vault(Base):
    __tablename__ = "vaults"
    __table_args__ = (Index("idx_vaults_user_due", "user_id", "target_date"),)
    id = Column(GUID, primary_key=True, default=uuid.uuid4)
    user_id = Column(GUID, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    name = Column(String(100), nullable=False)
    vault_type = Column(SQLEnum(VaultType, native_enum=False), nullable=False, default=VaultType.SAVINGS)
    target_amount = Column(Numeric(15, 2), nullable=False)
    allocated_amount = Column(Numeric(15, 2), nullable=False, default=Decimal("0.00"))
    target_date = Column(Date, nullable=True)
    is_locked = Column(Boolean, default=False)
    created_at = Column(DateTime(timezone=True), default=utc_now)

    user = relationship("User", back_populates="vaults")
    ledger_entries = relationship("LedgerEntry", back_populates="vault")


class Category(Base):
    __tablename__ = "categories"
    id = Column(GUID, primary_key=True, default=uuid.uuid4)
    user_id = Column(GUID, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    name = Column(String(50), nullable=False)
    category_type = Column(SQLEnum(CategoryType, native_enum=False), nullable=False)
    icon = Column(String(50), default="tag")
    color = Column(String(20), default="#64748b")
    monthly_budget = Column(Numeric(15, 2), nullable=True)

    user = relationship("User", back_populates="categories")


class Transaction(Base):
    __tablename__ = "transactions"
    __table_args__ = (Index("idx_transactions_user_date", "user_id", "transaction_date"),)
    id = Column(GUID, primary_key=True, default=uuid.uuid4)
    user_id = Column(GUID, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    description = Column(Text, nullable=False)
    raw_input_text = Column(Text, nullable=True)
    receipt_image_url = Column(String(512), nullable=True)
    source_channel = Column(String(20), nullable=False, default="WEB_AI")
    transaction_date = Column(DateTime(timezone=True), default=utc_now, index=True)
    created_at = Column(DateTime(timezone=True), default=utc_now)

    user = relationship("User", back_populates="transactions")
    ledger_entries = relationship("LedgerEntry", back_populates="transaction", cascade="all, delete-orphan")
    chat_message = relationship("ChatMessage", back_populates="transaction", uselist=False)


class TransactionDraft(Base):
    """AI-proposed transaction awaiting explicit user confirmation.

    A draft never touches balances, the ledger, runway, or vaults. Only
    confirm_draft() converts it into exactly one Transaction.
    """

    __tablename__ = "transaction_drafts"
    __table_args__ = (
        Index("idx_transaction_drafts_user_status", "user_id", "status"),
        UniqueConstraint("transaction_id", name="uq_transaction_drafts_transaction"),
    )
    id = Column(GUID, primary_key=True, default=uuid.uuid4)
    user_id = Column(GUID, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    action = Column(String(20), nullable=False)  # expense | income | transfer
    amount = Column(Numeric(15, 2), nullable=False)
    account_id = Column(GUID, ForeignKey("accounts.id"), nullable=False)
    to_account_id = Column(GUID, ForeignKey("accounts.id"), nullable=True)
    category_id = Column(GUID, ForeignKey("categories.id"), nullable=True)
    description = Column(Text, nullable=False)
    source_channel = Column(String(20), nullable=False, default="WEB_AI")
    raw_input_text = Column(Text, nullable=True)
    warnings_json = Column(Text, nullable=True)
    status = Column(
        SQLEnum(DraftStatus, native_enum=False),
        nullable=False,
        default=DraftStatus.PENDING,
    )
    transaction_id = Column(
        GUID, ForeignKey("transactions.id", ondelete="SET NULL"), nullable=True
    )
    created_at = Column(DateTime(timezone=True), default=utc_now)
    resolved_at = Column(DateTime(timezone=True), nullable=True)


class LedgerEntry(Base):
    __tablename__ = "ledger_entries"
    __table_args__ = (
        Index("idx_ledger_account_type", "account_id", "entry_type"),
        Index("idx_ledger_category_type", "category_id", "entry_type"),
    )
    id = Column(GUID, primary_key=True, default=uuid.uuid4)
    transaction_id = Column(GUID, ForeignKey("transactions.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id = Column(GUID, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    account_id = Column(GUID, ForeignKey("accounts.id"), nullable=True)
    category_id = Column(GUID, ForeignKey("categories.id"), nullable=True)
    vault_id = Column(GUID, ForeignKey("vaults.id"), nullable=True)
    entry_type = Column(SQLEnum(EntryType, native_enum=False), nullable=False)
    amount = Column(Numeric(15, 2), nullable=False)

    transaction = relationship("Transaction", back_populates="ledger_entries")
    vault = relationship("Vault", back_populates="ledger_entries")


class UserSettings(Base):
    __tablename__ = "user_settings"

    id = Column(GUID, primary_key=True, default=uuid.uuid4)
    user_id = Column(
        GUID,
        ForeignKey("users.id", ondelete="CASCADE"),
        unique=True,
        nullable=False,
        index=True,
    )
    ai_provider = Column(
        SQLEnum(AIProvider, native_enum=False),
        nullable=False,
        default=AIProvider.SYSTEM,
    )
    ai_protocol = Column(
        SQLEnum(AIProtocol, native_enum=False),
        nullable=True,
    )
    ai_base_url = Column(String(512), nullable=True)
    ai_model = Column(String(100), nullable=False, default="gemini-2.5-flash")
    encrypted_api_key = Column(Text, nullable=True)
    key_hint = Column(String(16), nullable=True)
    is_custom_ai_enabled = Column(Boolean, nullable=False, default=False)
    active_profile_id = Column(String(64), nullable=True)
    byok_profiles_json = Column(Text, nullable=True)
    shared_model_id = Column(
        GUID,
        ForeignKey("shared_ai_models.id", ondelete="SET NULL"),
        nullable=True,
    )
    created_at = Column(DateTime(timezone=True), default=utc_now)
    updated_at = Column(DateTime(timezone=True), default=utc_now, onupdate=utc_now)

    user = relationship("User", back_populates="settings")


class ChatMessage(Base):
    __tablename__ = "chat_messages"
    __table_args__ = (
        Index("idx_chat_messages_user_created", "user_id", "created_at"),
    )

    id = Column(GUID, primary_key=True, default=uuid.uuid4)
    user_id = Column(
        GUID,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    role = Column(String(20), nullable=False)  # "user" | "assistant"
    content = Column(Text, nullable=False)
    transaction_id = Column(
        GUID,
        ForeignKey("transactions.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    metadata_json = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), default=utc_now)

    user = relationship("User", back_populates="chat_messages")
    transaction = relationship("Transaction", back_populates="chat_message")


class PlatformAIConfig(Base):
    """Singleton platform-wide AI quota, burst rate limit, pause, and guardrail configuration."""

    __tablename__ = "platform_ai_configs"

    id = Column(Integer, primary_key=True, default=1)
    is_shared_ai_paused = Column(Boolean, nullable=False, default=False)
    user_daily_shared_quota = Column(Integer, nullable=False, default=30)
    global_daily_shared_cap = Column(Integer, nullable=False, default=2000)
    burst_chat_per_minute = Column(Integer, nullable=False, default=10)
    burst_media_per_minute = Column(Integer, nullable=False, default=3)
    burst_byok_per_minute = Column(Integer, nullable=False, default=20)
    guardrail_mode = Column(String(32), nullable=False, default="STRICT_FINANCE")
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now)


class SharedAIProvider(Base):
    """Admin-managed Shared AI provider endpoint and priority."""

    __tablename__ = "shared_ai_providers"

    id = Column(GUID, primary_key=True, default=uuid.uuid4)
    name = Column(String(100), nullable=False)
    protocol = Column(SQLEnum(SharedAIProtocol, native_enum=False), nullable=False)
    base_url = Column(String(512), nullable=True)
    priority = Column(Integer, nullable=False, default=100, index=True)
    is_enabled = Column(Boolean, nullable=False, default=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now)

    keys = relationship("SharedAIKey", back_populates="provider", cascade="all, delete-orphan")
    models = relationship("SharedAIModel", back_populates="provider", cascade="all, delete-orphan")


class SharedAIKey(Base):
    """Fernet-encrypted API key belonging to a SharedAIProvider with cooldown tracking."""

    __tablename__ = "shared_ai_keys"

    id = Column(GUID, primary_key=True, default=uuid.uuid4)
    provider_id = Column(
        GUID,
        ForeignKey("shared_ai_providers.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    label = Column(String(100), nullable=False, default="API Key")
    encrypted_key = Column(Text, nullable=False)
    key_hint = Column(String(16), nullable=False, default="")
    is_enabled = Column(Boolean, nullable=False, default=True)
    cooldown_until = Column(DateTime(timezone=True), nullable=True)
    failure_count = Column(Integer, nullable=False, default=0)
    last_error = Column(String(120), nullable=True)
    last_used_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now)

    provider = relationship("SharedAIProvider", back_populates="keys")


class SharedAIModel(Base):
    """Model entry under a SharedAIProvider with capability flags and rotation priority."""

    __tablename__ = "shared_ai_models"

    id = Column(GUID, primary_key=True, default=uuid.uuid4)
    provider_id = Column(
        GUID,
        ForeignKey("shared_ai_providers.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    model_name = Column(String(120), nullable=False)
    display_name = Column(String(120), nullable=False)
    supports_text = Column(Boolean, nullable=False, default=True)
    supports_vision = Column(Boolean, nullable=False, default=False)
    supports_audio = Column(Boolean, nullable=False, default=False)
    priority = Column(Integer, nullable=False, default=100, index=True)
    is_enabled = Column(Boolean, nullable=False, default=True)
    is_user_selectable = Column(Boolean, nullable=False, default=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now)

    provider = relationship("SharedAIProvider", back_populates="models")


class UserDailyAIUsage(Base):
    """Per-user WIB daily Shared AI request counter, bonus quota, and guardrail/rate metrics."""

    __tablename__ = "user_daily_ai_usages"
    __table_args__ = (
        UniqueConstraint("user_id", "usage_date", name="uq_user_daily_ai_usage"),
    )

    id = Column(GUID, primary_key=True, default=uuid.uuid4)
    user_id = Column(
        GUID,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    usage_date = Column(Date, nullable=False, index=True)
    request_count = Column(Integer, nullable=False, default=0)
    bonus_quota = Column(Integer, nullable=False, default=0)
    guardrail_blocked_count = Column(Integer, nullable=False, default=0)
    rate_limited_count = Column(Integer, nullable=False, default=0)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now)


class PlatformDailyAIUsage(Base):
    """Global WIB daily Shared AI usage and safety counter."""

    __tablename__ = "platform_daily_ai_usages"

    usage_date = Column(Date, primary_key=True)
    request_count = Column(Integer, nullable=False, default=0)
    guardrail_blocked_count = Column(Integer, nullable=False, default=0)
    rate_limited_count = Column(Integer, nullable=False, default=0)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now)


class AdminAuditLog(Base):
    """Audit trail of administrative actions on Shared AI, quotas, and user privileges."""

    __tablename__ = "admin_audit_logs"

    id = Column(GUID, primary_key=True, default=uuid.uuid4)
    admin_user_id = Column(
        GUID,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    action = Column(String(80), nullable=False, index=True)
    target_type = Column(String(60), nullable=True)
    target_id = Column(String(64), nullable=True)
    details_json = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now, index=True)




class AiJob(Base):
    """Muse long-poll bridge job queue (exhibition mode only).

    Payload holds the visitor prompt/media and is cleared on
    done/failed/expired; user_id never leaves the backend.
    """

    __tablename__ = "ai_jobs"
    __table_args__ = (
        Index("idx_ai_jobs_status_created", "status", "created_at"),
        Index("idx_ai_jobs_user_status", "user_id", "status"),
        Index("idx_ai_jobs_chain", "chain_id"),
        Index("idx_ai_jobs_affinity_room", "affinity_room", "status"),
        # One active job per user, enforced by the DB across workers.
        Index(
            "uq_ai_jobs_one_active_per_user",
            "user_id",
            unique=True,
            sqlite_where=text("status IN ('queued', 'claimed')"),
            postgresql_where=text("status IN ('queued', 'claimed')"),
        ),
    )
    id = Column(GUID, primary_key=True, default=uuid.uuid4)
    user_id = Column(GUID, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    status = Column(String(20), nullable=False, default="queued")  # queued|claimed|done|failed|expired
    kind = Column(String(20), nullable=False)  # chat|receipt|voice
    payload_json = Column(Text, nullable=True)
    result_json = Column(Text, nullable=True)
    draft_id = Column(
        GUID, ForeignKey("transaction_drafts.id", ondelete="SET NULL"), nullable=True
    )
    idempotency_key = Column(String(64), unique=True, nullable=False)
    lease_expires_at = Column(DateTime(timezone=True), nullable=True)
    # Visitor wait deadline (created_at + BRIDGE_WAIT_SECONDS); a result
    # arriving after the visitor timed out is rejected as expired.
    deadline_at = Column(DateTime(timezone=True), nullable=True)
    # Room affinity: all hops of one visitor request share chain_id.
    # affinity_room is the room that claimed hop 1 (empty string =
    # anonymous legacy room, NULL = unbound new job); only that room
    # may claim the hop until affinity_expires_at lapses (room died
    # between hops), after which any free room may take it and the
    # chain rebinds. claimed_by_room records the claiming room so the
    # runner can mark the next hop and results can be room-checked.
    chain_id = Column(String(64), nullable=True)
    affinity_room = Column(String(64), nullable=True)
    affinity_expires_at = Column(DateTime(timezone=True), nullable=True)
    claimed_by_room = Column(String(64), nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now)


class BridgeState(Base):
    """Singleton row (id=1) serializing bridge queue ops across workers.

    lock_counter is UPDATEd at the start of the enqueue/listener
    transaction: the row lock (PostgreSQL) / writer lock (SQLite)
    serializes those checks so the queue cap and listener cap are
    atomic across workers. listener_generation is a monotonic counter
    handed out to each listener registration, so a superseded long-poll
    can tell its generation is no longer the room's current one.
    """

    __tablename__ = "bridge_state"

    id = Column(Integer, primary_key=True)
    listener_generation = Column(Integer, nullable=False, default=0)
    lock_counter = Column(Integer, nullable=False, default=0)


class BridgeListener(Base):
    """One active Muse long-poll listener slot, keyed by room code.

    At most MAX_ACTIVE_LISTENERS rooms may hold a slot at once (see
    bridge_jobs.register_listener). The anonymous listener (no room
    code) uses the empty-string key, so it occupies exactly one slot
    and supersedes itself on reconnect, like any named room. Rows are
    released when the long-poll returns and expire shortly after the
    poll's wait window if the listener dies without returning.
    """

    __tablename__ = "bridge_listeners"
    __table_args__ = (Index("idx_bridge_listeners_expires", "expires_at"),)

    room = Column(String(64), primary_key=True)
    generation = Column(Integer, nullable=False)
    expires_at = Column(DateTime(timezone=True), nullable=False)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now)


class BridgeRoomBinding(Base):
    """A Muse room bound to one visitor request chain (room affinity).

    Created when a room claims hop 1 and refreshed while the chain is
    alive, including the gap between hops where no job is queued yet:
    a bound room polling again may only claim its own chain's next
    hop, never another user's job, so one room cannot serve two
    requests and leak context between them. Released on
    final/timeout/failed/lease expiry; expires_at is the backstop if
    a release is missed or the room dies. The anonymous legacy room
    uses the empty-string key, like BridgeListener.
    """

    __tablename__ = "bridge_room_bindings"
    __table_args__ = (Index("idx_bridge_room_bindings_expires", "expires_at"),)

    room = Column(String(64), primary_key=True)
    chain_id = Column(String(64), nullable=True)
    expires_at = Column(DateTime(timezone=True), nullable=False)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now)


class BridgeNonce(Base):
    """Seen HMAC nonces for the bridge listener (replay protection).

    expires_at is request-timestamp + skew window, so a future-dated
    request cannot be replayed after a receive-time-based expiry.
    """

    __tablename__ = "bridge_nonces"
    __table_args__ = (Index("idx_bridge_nonces_expires", "expires_at"),)

    nonce = Column(String(128), primary_key=True)
    expires_at = Column(DateTime(timezone=True), nullable=False)
