"""CLI entrypoint to promote or revoke administrator privileges by email."""

import argparse
import sys
from typing import Optional, Sequence

from rezekify.db.session import SessionLocal
from rezekify.services.auth import set_user_admin_status


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="Promote or revoke Rezekify administrator privileges for a user.",
    )
    parser.add_argument("--email", required=True, help="Target user email address")
    parser.add_argument(
        "--revoke",
        action="store_true",
        help="Revoke admin privileges instead of promoting",
    )
    args = parser.parse_args(argv)

    db = SessionLocal()
    try:
        user = set_user_admin_status(db, args.email, is_admin=not args.revoke)
        status_label = "dicabut" if args.revoke else "diberikan"
        print(f"Hak administrator untuk {user.email} berhasil {status_label}.")
        return 0
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    finally:
        db.close()


if __name__ == "__main__":
    raise SystemExit(main())
