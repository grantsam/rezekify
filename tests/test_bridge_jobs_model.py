"""AiJob model + bridge config defaults (Muse long-poll bridge, Fase 1.1)."""

import pytest
from sqlalchemy.exc import IntegrityError

from rezekify.core.config import Settings
from rezekify.db.models import AiJob


def test_bridge_config_defaults(monkeypatch):
    for name in (
        "EXHIBITION_MODE",
        "BRIDGE_HMAC_SECRET",
        "BRIDGE_WAIT_SECONDS",
        "BRIDGE_LEASE_SECONDS",
        "BRIDGE_QUEUE_MAX",
    ):
        monkeypatch.delenv(name, raising=False)
    cfg = Settings(_env_file=None)
    assert cfg.EXHIBITION_MODE is False
    assert cfg.BRIDGE_HMAC_SECRET == ""
    assert cfg.BRIDGE_WAIT_SECONDS == 85
    assert cfg.BRIDGE_LEASE_SECONDS == 120
    assert cfg.BRIDGE_QUEUE_MAX == 5


def test_ai_job_insert_defaults(db_session, sample_user):
    job = AiJob(
        user_id=sample_user.id,
        kind="text",
        payload_json='{"text": "beli kopi 20rb"}',
        idempotency_key="key-1",
    )
    db_session.add(job)
    db_session.commit()
    db_session.refresh(job)

    assert job.id is not None
    assert job.status == "queued"
    assert job.result_json is None
    assert job.draft_id is None
    assert job.lease_expires_at is None
    assert job.created_at is not None
    assert job.updated_at is not None


def test_ai_job_status_transition(db_session, sample_user):
    job = AiJob(user_id=sample_user.id, kind="receipt", idempotency_key="key-2")
    db_session.add(job)
    db_session.commit()
    job.status = "claimed"
    db_session.commit()
    db_session.refresh(job)
    assert job.status == "claimed"


def test_ai_job_idempotency_key_unique(db_session, sample_user):
    db_session.add(AiJob(user_id=sample_user.id, kind="text", idempotency_key="dup"))
    db_session.commit()
    db_session.add(AiJob(user_id=sample_user.id, kind="text", idempotency_key="dup"))
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()


def test_ai_job_indexes_and_draft_fk():
    table = AiJob.__table__
    index_cols = {tuple(c.name for c in idx.columns) for idx in table.indexes}
    assert ("status", "created_at") in index_cols
    assert ("user_id", "status") in index_cols
    draft_fks = list(table.c.draft_id.foreign_keys)
    assert len(draft_fks) == 1
    assert draft_fks[0].ondelete == "SET NULL"
    user_fks = list(table.c.user_id.foreign_keys)
    assert user_fks[0].ondelete == "CASCADE"
