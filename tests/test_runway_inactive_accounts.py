"""D1: saldo rekening nonaktif keluar dari semua total runway."""

from datetime import date
from decimal import Decimal

from rezekify.api.v1.accounts_router import deactivate_account
from rezekify.db.models import Account, AccountType
from rezekify.services.runway import RunwayService

TODAY = date(2026, 9, 18)


def test_inactive_bank_balance_excluded_from_totals(db_session, sample_user):
    db_session.add_all(
        [
            Account(
                user_id=sample_user.id,
                name="BCA Aktif",
                account_type=AccountType.BANK,
                current_balance=Decimal("1000000.00"),
                is_active=True,
            ),
            Account(
                user_id=sample_user.id,
                name="Bank Nonaktif",
                account_type=AccountType.BANK,
                current_balance=Decimal("3100000.00"),
                is_active=False,
            ),
        ]
    )
    db_session.commit()
    RunwayService.clear_cache(user_id=sample_user.id)

    report = RunwayService(db_session).calculate_runway(
        user_id=sample_user.id, today=TODAY, use_cache=False
    )

    assert report.total_liquid_cash == Decimal("1000000.00")
    # Saldo Bebas Pakai tidak memasukkan saldo nonaktif 3.100.000.
    assert report.operational_free_cash == Decimal("1000000.00")


def test_deactivate_clears_runway_cache_and_keeps_response(db_session, sample_user):
    active = Account(
        user_id=sample_user.id,
        name="BCA Aktif",
        account_type=AccountType.BANK,
        current_balance=Decimal("1000000.00"),
        is_active=True,
    )
    to_deactivate = Account(
        user_id=sample_user.id,
        name="Bank Akan Nonaktif",
        account_type=AccountType.BANK,
        current_balance=Decimal("3100000.00"),
        is_active=True,
    )
    db_session.add_all([active, to_deactivate])
    db_session.commit()
    RunwayService.clear_cache(user_id=sample_user.id)

    service = RunwayService(db_session)
    before = service.calculate_runway(user_id=sample_user.id, today=TODAY)
    assert before.total_liquid_cash == Decimal("4100000.00")

    result = deactivate_account(
        account_id=to_deactivate.id, current_user=sample_user, db=db_session
    )
    assert result == {"detail": "Rekening berhasil dinonaktifkan."}

    # Cache lama tidak boleh menyajikan total sebelum nonaktif.
    after = service.calculate_runway(user_id=sample_user.id, today=TODAY)
    assert after.total_liquid_cash == Decimal("1000000.00")
    assert after.operational_free_cash == Decimal("1000000.00")
