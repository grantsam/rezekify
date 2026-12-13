"""Bridge queue service: enqueue limits, atomic claim, complete/fail, expire."""

import json
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy.orm import sessionmaker

from rezekify.core.config import settings
from rezekify.db.models import AiJob, User
from rezekify.services.bridge_jobs import (
    JobConflict,
    QueueFull,
    UserJobActive,
    claim_next_job,
    complete_job,
    enqueue_job,
    expire_stale_jobs,
    fail_job,
    get_job,
)


def _make_user(db_session, n):
    user = User(
        email=f"bridge_user_{n}@rezekify.local",
        password_hash="test_hash",
        full_name=f"Bridge User {n}",
        monthly_cycle_day=1,
    )
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)
    return user


def _enqueue(db_session, user, key, kind="text"):
    return enqueue_job(
        db_session,
        user_id=user.id,
        kind=kind,
        payload={"text": "beli kopi 20rb"},
        idempotency_key=key,
    )


def test_enqueue_and_get(db_session, sample_user):
    job = _enqueue(db_session, sample_user, "k1")
    assert job.status == "queued"
    assert json.loads(job.payload_json) == {"text": "beli kopi 20rb"}
    assert get_job(db_session, job.id).id == job.id
    assert get_job(db_session, sample_user.id) is None


def test_enqueue_idempotent_returns_same_job(db_session, sample_user):
    first = _enqueue(db_session, sample_user, "same-key")
    again = _enqueue(db_session, sample_user, "same-key")
    assert again.id == first.id
    assert db_session.query(AiJob).count() == 1


def test_enqueue_second_active_job_same_user_rejected(db_session, sample_user):
    _enqueue(db_session, sample_user, "k1")
    with pytest.raises(UserJobActive):
        _enqueue(db_session, sample_user, "k2")


def test_enqueue_queue_full_at_max(db_session, monkeypatch):
    monkeypatch.setattr(settings, "BRIDGE_QUEUE_MAX", 5)
    users = [_make_user(db_session, i) for i in range(6)]
    for i, user in enumerate(users[:5]):
        _enqueue(db_session, user, f"full-{i}")
    with pytest.raises(QueueFull):
        _enqueue(db_session, users[5], "full-5")


def test_claim_oldest_first_and_atomic_two_sessions(db_session, db_engine):
    user_a = _make_user(db_session, 101)
    user_b = _make_user(db_session, 102)
    job_a = _enqueue(db_session, user_a, "claim-a")
    job_b = _enqueue(db_session, user_b, "claim-b")

    other_session = sessionmaker(bind=db_engine)()
    try:
        claimed_1 = claim_next_job(db_session, lease_seconds=120)
        claimed_2 = claim_next_job(other_session, lease_seconds=120)
        claimed_3 = claim_next_job(other_session, lease_seconds=120)
        claimed_ids = (
            claimed_1.id,
            claimed_1.status,
            claimed_1.lease_expires_at,
            claimed_2.id if claimed_2 else None,
        )
    finally:
        other_session.close()

    assert claimed_ids[0] == job_a.id
    assert claimed_ids[1] == "claimed"
    assert claimed_ids[2] is not None
    assert claimed_ids[3] == job_b.id
    assert claimed_3 is None


def test_complete_job_clears_payload_and_duplicate_conflicts(db_session, sample_user):
    job = _enqueue(db_session, sample_user, "complete-1")
    claim_next_job(db_session, lease_seconds=120)
    done = complete_job(db_session, job.id, {"status": "done", "reply": "ok"})
    assert done.status == "done"
    assert done.payload_json is None
    assert json.loads(done.result_json)["reply"] == "ok"
    with pytest.raises(JobConflict):
        complete_job(db_session, job.id, {"status": "done", "reply": "lagi"})


def test_complete_unclaimed_job_conflicts(db_session, sample_user):
    job = _enqueue(db_session, sample_user, "complete-queued")
    with pytest.raises(JobConflict):
        complete_job(db_session, job.id, {"status": "done"})


def test_fail_job(db_session, sample_user):
    job = _enqueue(db_session, sample_user, "fail-1")
    claim_next_job(db_session, lease_seconds=120)
    failed = fail_job(db_session, job.id, "validation")
    assert failed.status == "failed"
    assert failed.payload_json is None
    assert json.loads(failed.result_json) == {"status": "failed", "reason": "validation"}
    with pytest.raises(JobConflict):
        fail_job(db_session, job.id, "validation")


def test_expire_claimed_lease_and_old_queued(db_session, monkeypatch):
    monkeypatch.setattr(settings, "BRIDGE_WAIT_SECONDS", 10)
    user_a = _make_user(db_session, 201)
    user_b = _make_user(db_session, 202)
    claimed = _enqueue(db_session, user_a, "expire-claimed")
    claim_next_job(db_session, lease_seconds=120)
    queued = _enqueue(db_session, user_b, "expire-queued")

    past = datetime.now(timezone.utc) - timedelta(seconds=3600)
    db_session.query(AiJob).filter(AiJob.id == claimed.id).update(
        {"lease_expires_at": past}, synchronize_session=False
    )
    db_session.query(AiJob).filter(AiJob.id == queued.id).update(
        {"created_at": past}, synchronize_session=False
    )
    db_session.commit()
    db_session.expire_all()

    # Room affinity: a claimed job whose lease lapsed while its
    # visitor deadline still lives is requeued affinity-free (another
    # room may take the hop), not expired. Only the stale queued job
    # expires.
    assert expire_stale_jobs(db_session) == 1
    requeued = get_job(db_session, claimed.id)
    assert requeued.status == "queued"
    assert requeued.payload_json is not None
    assert requeued.claimed_by_room is None
    assert requeued.affinity_room is None
    expired = get_job(db_session, queued.id)
    assert expired.status == "expired"
    assert expired.payload_json is None
    # Idempotent: nothing left to expire.
    assert expire_stale_jobs(db_session) == 0


def test_complete_after_lease_expired_conflicts(db_session, sample_user):
    job = _enqueue(db_session, sample_user, "lease-late")
    claim_next_job(db_session, lease_seconds=120)
    past = datetime.now(timezone.utc) - timedelta(seconds=10)
    db_session.query(AiJob).filter(AiJob.id == job.id).update(
        {"lease_expires_at": past}, synchronize_session=False
    )
    db_session.commit()
    db_session.expire_all()
    with pytest.raises(JobConflict):
        complete_job(db_session, job.id, {"status": "done"})
