#!/usr/bin/env python3
"""Ledger concurrency audit: concurrent expenses against one account.

Spawns worker threads, each with its own session, recording expenses through
LedgerService, then audits from the database: final balance against the
expected value, debit total, credit total, and double-entry difference.
The database engine is reported because row-locking semantics differ
(PostgreSQL SELECT ... FOR UPDATE vs SQLite write serialization); balance
updates themselves are atomic SQL increments in LedgerService.

Usage: python3 evaluation/concurrency_test.py [--threads 20] [--per-thread 50]
       [--database-url sqlite:////tmp/rezekify-concurrency.db]
"""

import argparse
import json
import os
import sys
import threading
from decimal import Decimal
from pathlib import Path

os.environ.setdefault("ENVIRONMENT", "testing")
os.environ.setdefault("SECRET_KEY", "evaluation-only-secret-key-32-chars")

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--threads", type=int, default=20)
    parser.add_argument("--per-thread", type=int, default=50)
    parser.add_argument("--amount", default="1000")
    parser.add_argument("--database-url", default="sqlite:////tmp/rezekify-concurrency.db")
    parser.add_argument(
        "--out",
        default=str(Path(__file__).parent / "results" / "concurrency-result.json"),
    )
    args = parser.parse_args()

    os.environ["DATABASE_URL"] = args.database_url

    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from rezekify.db.models import (
        Account,
        AccountType,
        Base,
        Category,
        CategoryType,
        EntryType,
        LedgerEntry,
        Transaction,
        User,
    )
    from rezekify.services.ledger import LedgerService

    if args.database_url.startswith("sqlite:////"):
        db_path = Path(args.database_url.removeprefix("sqlite:///"))
        db_path.unlink(missing_ok=True)
    connect_args = {"check_same_thread": False, "timeout": 30} if "sqlite" in args.database_url else {}
    engine = create_engine(args.database_url, connect_args=connect_args)
    Base.metadata.create_all(engine)
    session_factory = sessionmaker(bind=engine)

    amount = Decimal(args.amount)
    total = args.threads * args.per_thread
    initial = Decimal("100000000.00")

    db = session_factory()
    user = User(email="concurrency@rezekify.local", password_hash="x", full_name="Concurrency")
    db.add(user)
    db.commit()
    account = Account(
        user_id=user.id, name="Tunai", account_type=AccountType.CASH,
        current_balance=initial, is_active=True,
    )
    category = Category(user_id=user.id, name="Makanan", category_type=CategoryType.EXPENSE)
    db.add_all([account, category])
    db.commit()
    user_id, account_id, category_id = user.id, account.id, category.id
    db.close()

    errors: list[str] = []

    def work() -> None:
        session = session_factory()
        try:
            ledger = LedgerService(session, auto_commit=True)
            for _ in range(args.per_thread):
                ledger.record_expense(
                    user_id=user_id,
                    account_id=account_id,
                    category_id=category_id,
                    amount=amount,
                    description="concurrency audit",
                )
        except Exception as exc:  # recorded, never hidden
            errors.append(repr(exc))
            session.rollback()
        finally:
            session.close()

    threads = [threading.Thread(target=work) for _ in range(args.threads)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    db = session_factory()
    final_balance = db.query(Account).filter_by(id=account_id).one().current_balance
    tx_count = db.query(Transaction).filter_by(user_id=user_id).count()
    debit_total = sum(
        (e.amount for e in db.query(LedgerEntry).filter_by(entry_type=EntryType.DEBIT).all()),
        Decimal("0"),
    )
    credit_total = sum(
        (e.amount for e in db.query(LedgerEntry).filter_by(entry_type=EntryType.CREDIT).all()),
        Decimal("0"),
    )
    db.close()

    expected_balance = initial - amount * total
    result = {
        "database_url_scheme": args.database_url.split("://")[0],
        "threads": args.threads,
        "per_thread": args.per_thread,
        "transactions_attempted": total,
        "transactions_committed": tx_count,
        "amount_each": str(amount),
        "initial_balance": str(initial),
        "expected_final_balance": str(expected_balance),
        "actual_final_balance": str(final_balance),
        "balance_difference": str(final_balance - expected_balance),
        "debit_total": str(debit_total),
        "credit_total": str(credit_total),
        "double_entry_difference": str(debit_total - credit_total),
        "errors": errors,
    }
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(result, indent=2))
    ok = (
        not errors
        and tx_count == total
        and final_balance == expected_balance
        and debit_total == credit_total
    )
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
