from decimal import Decimal
import io
from unittest.mock import AsyncMock, patch
from uuid import uuid4
import pytest
from fastapi.testclient import TestClient
from PIL import Image
from rezekify.api.deps import get_db
from rezekify.api.main import app
from rezekify.core.security import create_access_token
from rezekify.db.models import Account, AccountType, Category, CategoryType, ChatMessage, EntryType, LedgerEntry, Transaction, User


@pytest.fixture(autouse=True)
def override_db(db_session):
    def _get_db():
        yield db_session

    old_override = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = _get_db
    try:
        yield
    finally:
        if old_override is not None:
            app.dependency_overrides[get_db] = old_override
        else:
            app.dependency_overrides.pop(get_db, None)


def test_chat_messages_lifecycle_and_tenant_isolation(sample_user, db_session):
    client = TestClient(app)
    token = create_access_token({"sub": str(sample_user.id)})
    headers = {"Authorization": f"Bearer {token}"}

    # 1. Post a chat message
    with patch(
        "rezekify.agent.orchestrator.AgentOrchestrator.handle_message_async",
        new_callable=AsyncMock,
        return_value={
            "reply": "✅ Tercatat: Rp 30,000",
            "transaction_id": None,
            "transaction": None,
            "telemetry": {
                "operational_free_cash": Decimal("100000"),
                "daily_safe_runway": Decimal("10000"),
                "days_remaining": 10,
                "health_status": "HEALTHY",
            },
        },
    ):
        res = client.post("/api/v1/dashboard/ai-chat", json={"message": "beli bensin 30rb"}, headers=headers)
        assert res.status_code == 200
        data = res.json()
        assert "reply" in data
        assert data["reply"] == "✅ Tercatat: Rp 30,000"
        assert data["telemetry"]["operational_free_cash"] == 100000

    # 2. Get chat history
    get_res = client.get("/api/v1/dashboard/ai-chat/messages", headers=headers)
    assert get_res.status_code == 200
    messages = get_res.json()
    assert len(messages) >= 2
    assert messages[-2]["role"] == "user"
    assert messages[-2]["content"] == "beli bensin 30rb"
    assert messages[-1]["role"] == "assistant"

    # Tenant isolation check: create second user with messages
    other_user = User(
        email="other_user@rezekify.local",
        password_hash="test_hash_xyz",
        full_name="User Lain",
        monthly_cycle_day=1,
    )
    db_session.add(other_user)
    db_session.commit()
    other_msg = ChatMessage(
        user_id=other_user.id,
        role="user",
        content="pesan rahasia user lain",
    )
    db_session.add(other_msg)
    db_session.commit()

    # User 1 should NOT see user 2's message
    get_res_u1 = client.get("/api/v1/dashboard/ai-chat/messages", headers=headers)
    assert not any(m["content"] == "pesan rahasia user lain" for m in get_res_u1.json())

    # 3. Clear chat messages for user 1
    del_res = client.delete("/api/v1/dashboard/ai-chat/messages", headers=headers)
    assert del_res.status_code == 200
    assert del_res.json()["status"] == "cleared"

    # 4. Verify user 1 messages are empty
    get_res_after = client.get("/api/v1/dashboard/ai-chat/messages", headers=headers)
    assert len(get_res_after.json()) == 0

    # User 2 message must remain untouched
    db_session.refresh(other_msg)
    assert other_msg.id is not None


def _make_test_jpeg() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (1, 1), (255, 255, 255)).save(buf, format="JPEG")
    return buf.getvalue()


def test_ai_receipt_endpoint_persists_messages_and_returns_enriched(sample_user, db_session):
    client = TestClient(app)
    token = create_access_token({"sub": str(sample_user.id)})
    headers = {"Authorization": f"Bearer {token}"}
    fake_jpeg = io.BytesIO(_make_test_jpeg())

    tx_id = uuid4()
    with patch(
        "rezekify.agent.orchestrator.AgentOrchestrator.handle_message_async",
        new_callable=AsyncMock,
        return_value={
            "reply": "✅ Struk berhasil dicatat Rp 45.000",
            "transaction_id": tx_id,
            "transaction": {
                "id": tx_id,
                "amount": Decimal("45000"),
                "account_name": "BCA",
                "category_name": "Belanja",
                "description": "Struk Supermarket",
                "type": "EXPENSE",
                "account_balance_after": Decimal("500000"),
            },
            "telemetry": {
                "operational_free_cash": Decimal("500000"),
                "daily_safe_runway": Decimal("25000"),
                "days_remaining": 20,
                "health_status": "HEALTHY",
            },
            "traces": [{"hop": 1, "thought": "Membaca gambar struk", "tool_name": None}],
            "thought": "Membaca gambar struk",
        },
    ):
        res = client.post(
            "/api/v1/dashboard/ai-receipt",
            files={"file": ("receipt.jpg", fake_jpeg, "image/jpeg")},
            data={"message": "Catat struk ini"},
            headers=headers,
        )
        assert res.status_code == 200
        data = res.json()
        assert data["reply"] == "✅ Struk berhasil dicatat Rp 45.000"
        assert data["transaction"]["amount"] == 45000
        assert data["transaction"]["account_name"] == "BCA"
        assert data["telemetry"]["daily_safe_runway"] == 25000
        assert data["thought"] == "Membaca gambar struk"
        assert len(data["traces"]) == 1

    # Verify messages saved
    get_res = client.get("/api/v1/dashboard/ai-chat/messages", headers=headers)
    assert get_res.status_code == 200
    msgs = get_res.json()
    assert len(msgs) >= 2
    assert msgs[-2]["role"] == "user"
    assert msgs[-2]["metadata"]["type"] == "receipt"
    assert msgs[-1]["role"] == "assistant"
    assert msgs[-1]["transaction"]["description"] == "Struk Supermarket"


def test_ai_voice_endpoint_persists_messages_and_returns_enriched(sample_user, db_session):
    client = TestClient(app)
    token = create_access_token({"sub": str(sample_user.id)})
    headers = {"Authorization": f"Bearer {token}"}
    fake_audio = io.BytesIO(b"\x1a\x45\xdf\xa3fake-webm-audio-bytes-for-test")

    with patch(
        "rezekify.agent.orchestrator.AgentOrchestrator.handle_voice_async",
        new_callable=AsyncMock,
        return_value={
            "reply": "✅ Tercatat: Kopi Rp 20.000",
            "transcription": "beli kopi dua puluh ribu tunai",
            "transaction_id": None,
            "transaction": None,
            "telemetry": {
                "operational_free_cash": Decimal("200000"),
                "daily_safe_runway": Decimal("15000"),
                "days_remaining": 12,
                "health_status": "HEALTHY",
            },
            "traces": [{"hop": 1, "thought": "Mendengarkan audio suara", "tool_name": None}],
            "thought": "Mendengarkan audio suara",
        },
    ):
        res = client.post(
            "/api/v1/dashboard/ai-voice",
            files={"file": ("voice.webm", fake_audio, "audio/webm")},
            data={"message": ""},
            headers=headers,
        )
        assert res.status_code == 200
        data = res.json()
        assert data["reply"] == "✅ Tercatat: Kopi Rp 20.000"
        assert data["transcription"] == "beli kopi dua puluh ribu tunai"
        assert data["telemetry"]["operational_free_cash"] == 200000
        assert data["thought"] == "Mendengarkan audio suara"
        assert len(data["traces"]) == 1

    # Verify saved messages
    get_res = client.get("/api/v1/dashboard/ai-chat/messages", headers=headers)
    assert get_res.status_code == 200
    msgs = get_res.json()
    voice_user_msg = next((m for m in msgs if m.get("metadata", {}).get("type") == "voice"), None)
    assert voice_user_msg is not None
    assert voice_user_msg["metadata"]["transcription"] == "beli kopi dua puluh ribu tunai"


def test_chat_messages_pagination_and_eager_loaded_transaction(sample_user, db_session):
    client = TestClient(app)
    token = create_access_token({"sub": str(sample_user.id)})
    headers = {"Authorization": f"Bearer {token}"}

    # Create account, category, transaction, ledger entries
    acc = Account(
        user_id=sample_user.id,
        name="Mandiri",
        account_type=AccountType.BANK,
        current_balance=Decimal("750000.00"),
    )
    cat = Category(
        user_id=sample_user.id,
        name="Transport",
        category_type=CategoryType.EXPENSE,
    )
    db_session.add_all([acc, cat])
    db_session.commit()

    tx = Transaction(
        user_id=sample_user.id,
        description="Bensin Motor",
        source_channel="AI_AGENT",
    )
    db_session.add(tx)
    db_session.commit()

    entry = LedgerEntry(
        transaction_id=tx.id,
        user_id=sample_user.id,
        account_id=acc.id,
        category_id=cat.id,
        entry_type=EntryType.CREDIT,
        amount=Decimal("35000.00"),
    )
    db_session.add(entry)

    # Chat message linking transaction without metadata_json
    msg = ChatMessage(
        user_id=sample_user.id,
        role="assistant",
        content="✅ Dicatat bensin 35rb",
        transaction_id=tx.id,
    )
    db_session.add(msg)
    db_session.commit()

    res = client.get("/api/v1/dashboard/ai-chat/messages?limit=10&offset=0", headers=headers)
    assert res.status_code == 200
    items = res.json()
    found = next((m for m in items if m["id"] == str(msg.id)), None)
    assert found is not None
    assert found["transaction"]["amount"] == 35000
    assert found["transaction"]["account_name"] == "Mandiri"
    assert found["transaction"]["category_name"] == "Transport"
    assert found["transaction"]["account_balance_after"] == 750000


def test_ai_chat_traces_and_thought_persistence(sample_user, db_session):
    client = TestClient(app)
    token = create_access_token({"sub": str(sample_user.id)})
    headers = {"Authorization": f"Bearer {token}"}

    sample_traces = [
        {
            "hop": 1,
            "thought": "Mengecek status runway",
            "tool_name": "get_runway_telemetry",
            "tool_args": {},
            "observation": {"operational_free_cash": 1000000},
        },
        {
            "hop": 2,
            "thought": "Menyusun jawaban akhir",
            "tool_name": None,
            "tool_args": None,
            "observation": None,
        },
    ]

    with patch(
        "rezekify.agent.orchestrator.AgentOrchestrator.handle_message_async",
        new_callable=AsyncMock,
        return_value={
            "reply": "Saldo bebas Anda Rp 1.000.000",
            "transaction_id": None,
            "transaction": None,
            "telemetry": {
                "operational_free_cash": Decimal("1000000"),
                "daily_safe_runway": Decimal("50000"),
                "days_remaining": 20,
                "health_status": "HEALTHY",
            },
            "traces": sample_traces,
            "thought": "Menyusun jawaban akhir",
        },
    ):
        res = client.post("/api/v1/dashboard/ai-chat", json={"message": "Cek saldo bebas"}, headers=headers)
        assert res.status_code == 200
        data = res.json()
        assert data["traces"] is not None
        assert len(data["traces"]) == 2
        assert data["traces"][0]["tool_name"] == "get_runway_telemetry"
        assert data["thought"] == "Menyusun jawaban akhir"

    # Verify persisted in message history metadata
    get_res = client.get("/api/v1/dashboard/ai-chat/messages", headers=headers)
    assert get_res.status_code == 200
    msgs = get_res.json()
    asst_msg = msgs[-1]
    assert asst_msg["role"] == "assistant"
    assert asst_msg["metadata"]["traces"] == sample_traces
    assert asst_msg["metadata"]["thought"] == "Menyusun jawaban akhir"


def test_chat_messages_latest_50_chronological_and_before_id_cursor_pagination(sample_user, db_session):
    from datetime import datetime, timedelta, timezone

    client = TestClient(app)
    token = create_access_token({"sub": str(sample_user.id)})
    headers = {"Authorization": f"Bearer {token}"}

    base = datetime(2026, 12, 1, 8, 0, tzinfo=timezone.utc)
    msgs = []
    for i in range(60):
        m = ChatMessage(
            user_id=sample_user.id,
            role="user" if i % 2 == 0 else "assistant",
            content=f"Pesan {i:02d}",
            created_at=base + timedelta(minutes=i),
        )
        db_session.add(m)
        msgs.append(m)

    other_user = User(
        email="cursor-other@rezekify.local",
        password_hash="pw",
        full_name="Other",
    )
    db_session.add(other_user)
    db_session.flush()
    other_msg = ChatMessage(
        user_id=other_user.id,
        role="user",
        content="Milik user lain",
        created_at=base,
    )
    db_session.add(other_msg)
    db_session.commit()

    # Latest 50 in chronological order (10..59)
    res_latest = client.get("/api/v1/dashboard/ai-chat/messages?limit=50&offset=0", headers=headers)
    assert res_latest.status_code == 200
    latest_items = res_latest.json()
    assert len(latest_items) == 50
    assert [m["content"] for m in latest_items] == [f"Pesan {i:02d}" for i in range(10, 60)]

    # Cursor before_id = oldest item in latest page (Pesan 10) -> returns oldest 10 (00..09) chronologically
    anchor_id = latest_items[0]["id"]
    res_older = client.get(
        f"/api/v1/dashboard/ai-chat/messages?limit=50&offset=0&before_id={anchor_id}",
        headers=headers,
    )
    assert res_older.status_code == 200
    older_items = res_older.json()
    assert len(older_items) == 10
    assert [m["content"] for m in older_items] == [f"Pesan {i:02d}" for i in range(0, 10)]

    # Unknown or other-user before_id returns 404
    res_missing = client.get(
        f"/api/v1/dashboard/ai-chat/messages?before_id={uuid4()}",
        headers=headers,
    )
    assert res_missing.status_code == 404

    res_foreign = client.get(
        f"/api/v1/dashboard/ai-chat/messages?before_id={other_msg.id}",
        headers=headers,
    )
    assert res_foreign.status_code == 404


def test_ai_chat_passes_exclude_message_id_to_orchestrator(sample_user, db_session):
    client = TestClient(app)
    token = create_access_token({"sub": str(sample_user.id)})
    headers = {"Authorization": f"Bearer {token}"}

    with patch(
        "rezekify.agent.orchestrator.AgentOrchestrator.handle_message_async",
        new_callable=AsyncMock,
        return_value={"reply": "Siap!", "transaction_id": None, "transaction": None, "telemetry": None},
    ) as mock_handle:
        res = client.post("/api/v1/dashboard/ai-chat", json={"message": "halo baru"}, headers=headers)
        assert res.status_code == 200

    user_msg = (
        db_session.query(ChatMessage)
        .filter(ChatMessage.user_id == sample_user.id, ChatMessage.role == "user")
        .first()
    )
    assert user_msg is not None
    assert mock_handle.call_args.kwargs.get("exclude_message_id") == user_msg.id


def test_rapid_ai_chat_posts_preserve_user_before_assistant_ordering(sample_user, db_session):
    client = TestClient(app)
    token = create_access_token({"sub": str(sample_user.id)})
    headers = {"Authorization": f"Bearer {token}"}

    with patch(
        "rezekify.agent.orchestrator.AgentOrchestrator.handle_message_async",
        new_callable=AsyncMock,
        return_value={"reply": "Oke", "transaction_id": None, "transaction": None, "telemetry": None},
    ):
        for i in range(6):
            res = client.post("/api/v1/dashboard/ai-chat", json={"message": f"msg-{i}"}, headers=headers)
            assert res.status_code == 200

    items = client.get("/api/v1/dashboard/ai-chat/messages?limit=50&offset=0", headers=headers).json()
    assert len(items) == 12
    assert [m["role"] for m in items] == ["user", "assistant"] * 6



