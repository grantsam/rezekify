"""Tool schemas and deterministic dispatcher for Autonomous Financial Copilot."""

from datetime import date
from decimal import Decimal
from typing import Any, Dict, List, Optional, cast
from uuid import UUID

from pydantic import BaseModel, Field, ValidationError, model_validator
from sqlalchemy.orm import Session

from rezekify.db.models import Account, Category, CategoryType, Vault
from rezekify.services.faceted_query import FacetedQueryEngine, FacetedQueryParams
from rezekify.services.ledger import LedgerService
from rezekify.services.runway import RunwayService
from rezekify.services.transaction_drafts import parse_idr_amount
from rezekify.services.vault_distribution import (
    calculate_priority_bills_distribution,
    calculate_proportional_distribution,
)
from rezekify.services.vault_reconciliation import advance_one_month


AGENT_TOOL_DEFINITIONS: List[Dict[str, Any]] = [
    {
        "name": "query_financial_ledger",
        "description": "Universal analytical query engine to aggregate, filter, and compare historical ledger transactions with deterministic DB math.",
        "parameters": {
            "type": "object",
            "properties": {
                "flow_type": {
                    "type": "string",
                    "enum": ["EXPENSE", "INCOME", "TRANSFER", "ALL"],
                    "description": "Transaction flow type to analyze. Default: EXPENSE.",
                },
                "start_date": {
                    "type": "string",
                    "description": "Start date in ISO format YYYY-MM-DD.",
                },
                "end_date": {
                    "type": "string",
                    "description": "End date in ISO format YYYY-MM-DD.",
                },
                "categories": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "List of category names to filter (e.g. ['Makanan', 'Transport']).",
                },
                "accounts": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "List of account names to filter (e.g. ['BCA', 'Cash']).",
                },
                "keyword": {
                    "type": "string",
                    "description": "Substring search on transaction description.",
                },
                "min_amount": {"type": "number", "description": "Minimum transaction amount."},
                "max_amount": {"type": "number", "description": "Maximum transaction amount."},
                "group_by": {
                    "type": "string",
                    "enum": ["category", "account", "month", "day", "none"],
                    "description": "Grouping dimension. Use 'none' for individual items.",
                },
                "compare_with_previous_period": {
                    "type": "boolean",
                    "description": "Computes delta comparison with previous time period window.",
                },
                "limit": {
                    "type": "integer",
                    "description": "Maximum number of items/groups to return (capped at 200).",
                },
                "order_by": {
                    "type": "string",
                    "enum": ["date_desc", "date_asc", "amount_desc", "amount_asc"],
                    "description": "Sorting order for items query. Default: date_desc.",
                },
            },
            "required": [],
        },
    },
    {
        "name": "get_runway_telemetry",
        "description": "Fetches active financial health metrics: operational free cash, daily safe runway, days remaining in cycle, health status, and upcoming bills.",
        "parameters": {
            "type": "object",
            "properties": {},
            "required": [],
        },
    },
    {
        "name": "simulate_purchase",
        "description": "Simulates the financial impact of a planned discretionary purchase on daily runway without altering database records.",
        "parameters": {
            "type": "object",
            "properties": {
                "planned_amount": {
                    "type": "number",
                    "description": "Planned purchase amount in IDR (positive number).",
                },
                "category_name": {
                    "type": "string",
                    "description": "Category of the planned purchase.",
                },
                "account_name": {
                    "type": "string",
                    "description": "Account intended for payment.",
                },
            },
            "required": ["planned_amount"],
        },
    },
    {
        "name": "record_transaction",
        "description": "Proposes a transaction draft (expense, income, or transfer) for explicit user confirmation. Does not alter balances or the ledger until the user confirms the draft.",
        "parameters": {
            "type": "object",
            "properties": {
                "action": {
                    "type": "string",
                    "enum": ["expense", "income", "transfer"],
                    "description": "Transaction action type.",
                },
                "amount": {
                    "type": "number",
                    "description": "Transaction amount in Rupiah (positive number).",
                },
                "account_name": {
                    "type": "string",
                    "description": "Payment/storage account name (e.g. BCA, GoPay, Cash).",
                },
                "from_account": {
                    "type": "string",
                    "description": "Source account name (alias for account_name).",
                },
                "category_name": {
                    "type": "string",
                    "description": "Category name (required for expense/income).",
                },
                "description": {
                    "type": "string",
                    "description": "Brief description of the transaction.",
                },
                "note": {
                    "type": "string",
                    "description": "Transaction note or description (alias for description).",
                },
                "to_account_name": {
                    "type": "string",
                    "description": "Destination account name (for transfers only).",
                },
                "to_account": {
                    "type": "string",
                    "description": "Destination account name (alias for to_account_name).",
                },
            },
            "required": ["action", "amount", "account_name", "description"],
        },
    },
    {
        "name": "create_category",
        "description": "Creates a transaction category for the user (idempotent: an existing category with the same name and type is returned unchanged). Call this before record_transaction when the category the user named does not exist yet; never tell the user to create it manually.",
        "parameters": {
            "type": "object",
            "properties": {
                "name": {
                    "type": "string",
                    "description": "Category name as named by the user (e.g. Pulsa, Makanan & Minuman). Max 50 characters.",
                },
                "category_type": {
                    "type": "string",
                    "enum": ["EXPENSE", "INCOME"],
                    "description": "EXPENSE for spending categories, INCOME for earning categories. Default: EXPENSE.",
                },
            },
            "required": ["name"],
        },
    },
    {
        "name": "create_account",
        "description": "Creates a money account for the user at zero balance (idempotent: an existing account with the same name is returned unchanged). Call this before record_transaction when the account the user named does not exist yet, or when the user explicitly asks to create an account; never tell the user to create it manually. Similar names (BCA vs BCA Syariah) are refused with candidates so you can ask which account was meant.",
        "parameters": {
            "type": "object",
            "properties": {
                "name": {
                    "type": "string",
                    "description": "Account name as named by the user (e.g. DANA, BCA, Tunai). Max 100 characters.",
                },
                "account_type": {
                    "type": "string",
                    "enum": ["CASH", "BANK", "EWALLET"],
                    "description": "Optional; inferred deterministically when omitted (DANA/OVO/GoPay -> EWALLET, Tunai -> CASH, otherwise BANK).",
                },
            },
            "required": ["name"],
        },
    },
    {
        "name": "manage_vault",
        "description": "Kelola pos alokasi dana dan sinking fund (vault): nabung/deposit dana, bayar tagihan (dengan pembukuan otomatis), kunci/buka vault, periksa status vault, atau distribusi dana lump-sum ke banyak vault sekaligus.",
        "parameters": {
            "type": "object",
            "properties": {
                "action": {
                    "type": "string",
                    "enum": ["deposit", "pay_bill", "toggle_lock", "check_status", "distribute"],
                    "description": "Aksi pada vault: 'deposit' (tambah saldo alokasi), 'pay_bill' (bayar tagihan & catat pengeluaran), 'toggle_lock' (kunci/buka kunci), 'check_status' (lihat progres vault), atau 'distribute' (alokasi lump-sum otomatis ke banyak vault).",
                },
                "vault_name": {
                    "type": "string",
                    "description": "Nama atau kata kunci nama vault/pos tabungan/tagihan (misal: 'Dana Darurat', 'Listrik PLN'). Opsional untuk 'check_status' dan 'distribute'.",
                },
                "amount": {
                    "type": "number",
                    "description": "Nominal uang dalam Rupiah untuk deposit, pembayaran tagihan, atau total alokasi lump-sum pada 'distribute'.",
                },
                "account_name": {
                    "type": "string",
                    "description": "Nama akun sumber pembayaran atau deposit (misal: 'BCA', 'Mandiri', 'Cash').",
                },
                "lock_state": {
                    "type": "boolean",
                    "description": "Status kunci target (opsional, jika ingin mengunci/membuka eksplisit).",
                },
                "strategy": {
                    "type": "string",
                    "enum": ["priority_bills", "proportional"],
                    "description": "Strategi pembagian untuk action='distribute' ('priority_bills' atau 'proportional'). Default: 'priority_bills'.",
                },
            },
            "required": ["action"],
        },
    },
]

FINANCIAL_TOOLS: List[Dict[str, Any]] = AGENT_TOOL_DEFINITIONS


class QueryLedgerArgs(BaseModel):
    flow_type: Optional[str] = "EXPENSE"
    start_date: Optional[str] = None
    end_date: Optional[str] = None
    categories: Optional[List[str]] = None
    accounts: Optional[List[str]] = None
    keyword: Optional[str] = None
    min_amount: Optional[Decimal] = None
    max_amount: Optional[Decimal] = None
    group_by: Optional[str] = "none"
    compare_with_previous_period: Optional[bool] = False
    limit: Optional[int] = 50
    order_by: Optional[str] = "date_desc"

    @model_validator(mode="before")
    @classmethod
    def sanitize_arguments(cls, data: Any) -> Any:
        if isinstance(data, dict):
            d = dict(data)
            raw_flow = d.get("flow_type")
            if not raw_flow:
                d["flow_type"] = "EXPENSE"
            elif isinstance(raw_flow, str):
                f_upper = raw_flow.strip().upper()
                d["flow_type"] = "ALL" if f_upper in ("ALL", "SEMUA") else f_upper
            if d.get("group_by") is None:
                d["group_by"] = "none"
            if d.get("compare_with_previous_period") is None:
                d["compare_with_previous_period"] = False
            if d.get("limit") is None:
                d["limit"] = 50
            if d.get("order_by") is None:
                d["order_by"] = "date_desc"
            return d
        return data


class SimulatePurchaseArgs(BaseModel):
    planned_amount: Decimal = Field(gt=0)
    category_name: Optional[str] = None
    account_name: Optional[str] = None

    @model_validator(mode="before")
    @classmethod
    def sanitize_arguments(cls, data: Any) -> Any:
        if isinstance(data, dict):
            d = dict(data)
            amt = d.get("planned_amount")
            if isinstance(amt, str):
                try:
                    d["planned_amount"] = parse_idr_amount(amt)
                except Exception:
                    pass
            elif isinstance(amt, (int, float)) and not isinstance(amt, bool):
                d["planned_amount"] = Decimal(str(amt))
            return {k: v for k, v in d.items() if v is not None}
        return data


class RecordTransactionArgs(BaseModel):
    action: str
    amount: Decimal = Field(gt=0)
    account_name: Optional[str] = None
    from_account: Optional[str] = None
    description: Optional[str] = None
    note: Optional[str] = None
    category_name: Optional[str] = None
    to_account_name: Optional[str] = None
    to_account: Optional[str] = None

    @model_validator(mode="before")
    @classmethod
    def sanitize_arguments(cls, data: Any) -> Any:
        if isinstance(data, dict):
            d = dict(data)
            amt = d.get("amount")
            if isinstance(amt, str):
                try:
                    d["amount"] = parse_idr_amount(amt)
                except Exception:
                    pass
            elif isinstance(amt, (int, float)) and not isinstance(amt, bool):
                d["amount"] = Decimal(str(amt))
            return {k: v for k, v in d.items() if v is not None}
        return data

    @model_validator(mode="after")
    def validate_accounts(self) -> "RecordTransactionArgs":
        if not self.account_name and not self.from_account:
            raise ValueError("account_name or from_account is required.")
        if not self.account_name:
            self.account_name = self.from_account
        if not self.from_account:
            self.from_account = self.account_name
        if not self.to_account_name and self.to_account:
            self.to_account_name = self.to_account
        if not self.to_account and self.to_account_name:
            self.to_account = self.to_account_name
        self.description = self.description or self.note or "Transaksi"
        return self


class CreateCategoryArgs(BaseModel):
    name: Any = None
    category_type: Any = "EXPENSE"

    @model_validator(mode="before")
    @classmethod
    def sanitize_arguments(cls, data: Any) -> Any:
        if isinstance(data, dict):
            d = dict(data)
            if not d.get("name"):
                d["name"] = d.get("category_name") or d.get("category")
            if not d.get("category_type"):
                d["category_type"] = d.get("type") or "EXPENSE"
            return d
        return data


class CreateAccountArgs(BaseModel):
    name: Any = None
    account_type: Any = None

    @model_validator(mode="before")
    @classmethod
    def sanitize_arguments(cls, data: Any) -> Any:
        if isinstance(data, dict):
            d = dict(data)
            if not d.get("name"):
                d["name"] = d.get("account_name") or d.get("account")
            if not d.get("account_type"):
                d["account_type"] = d.get("type")
            return d
        return data


class ManageVaultArgs(BaseModel):
    action: str
    vault_name: Optional[str] = None
    amount: Optional[Decimal] = None
    account_name: Optional[str] = None
    lock_state: Optional[bool] = None
    strategy: Optional[str] = "priority_bills"

    @model_validator(mode="before")
    @classmethod
    def sanitize_arguments(cls, data: Any) -> Any:
        if isinstance(data, dict):
            d = dict(data)
            if "action" in d and isinstance(d["action"], str):
                d["action"] = d["action"].strip().lower()
            if "strategy" in d and isinstance(d["strategy"], str):
                d["strategy"] = d["strategy"].strip().lower()
            amt = d.get("amount")
            if isinstance(amt, str):
                try:
                    d["amount"] = parse_idr_amount(amt)
                except Exception:
                    d["amount"] = None
            elif isinstance(amt, (int, float)) and not isinstance(amt, bool):
                d["amount"] = Decimal(str(amt))
            return d
        return data


class AgentToolDispatcher:
    """Dispatches tool invocations to deterministic Layer 1 services.

    ponytail: synchronous in-thread dispatch; add async worker if custom webhook tools are added.
    """

    def __init__(self, db: Session):
        self.db = db
        self.faceted_engine = FacetedQueryEngine(db)
        self.runway_service = RunwayService(db)
        self.ledger_service = LedgerService(db, auto_commit=True)

    def dispatch(self, user_id: Any, tool_name: Any, arguments: Dict[str, Any]) -> Dict[str, Any]:
        """Dispatches tool call with strict argument validation and error containment."""
        try:
            if isinstance(user_id, str) and user_id in {
                "query_financial_ledger",
                "get_runway_telemetry",
                "simulate_purchase",
                "record_transaction",
                "create_category",
                "create_account",
                "manage_vault",
            }:
                user_id, tool_name = tool_name, user_id

            if isinstance(user_id, str):
                try:
                    user_id = UUID(user_id)
                except ValueError:
                    pass

            if tool_name == "query_financial_ledger":
                return self._dispatch_query_ledger(user_id, arguments)
            elif tool_name == "get_runway_telemetry":
                return self._dispatch_get_runway(user_id)
            elif tool_name == "simulate_purchase":
                return self._dispatch_simulate_purchase(user_id, arguments)
            elif tool_name == "record_transaction":
                return self._dispatch_record_transaction(user_id, arguments)
            elif tool_name == "create_category":
                return self._dispatch_create_category(user_id, arguments)
            elif tool_name == "create_account":
                return self._dispatch_create_account(user_id, arguments)
            elif tool_name == "manage_vault":
                return self._dispatch_manage_vault(user_id, arguments)
            else:
                msg = f"Alat '{tool_name}' tidak dikenal atau tidak tersedia."
                return {
                    "status": "error",
                    "message": msg,
                    "error": msg,
                }
        except (ValidationError, ValueError, Exception) as exc:
            self.db.rollback()
            return {
                "status": "error",
                "message": str(exc),
                "error": str(exc),
            }

    def _dispatch_query_ledger(self, user_id: UUID, arguments: Dict[str, Any]) -> Dict[str, Any]:
        validated = QueryLedgerArgs(**arguments)
        s_date = date.fromisoformat(validated.start_date) if validated.start_date else None
        e_date = date.fromisoformat(validated.end_date) if validated.end_date else None

        params = FacetedQueryParams(
            flow_type=validated.flow_type or "EXPENSE",
            start_date=s_date,
            end_date=e_date,
            categories=validated.categories,
            accounts=validated.accounts,
            keyword=validated.keyword,
            min_amount=validated.min_amount,
            max_amount=validated.max_amount,
            group_by=validated.group_by or "none",
            compare_with_previous_period=bool(validated.compare_with_previous_period),
            limit=validated.limit or 50,
            order_by=validated.order_by or "date_desc",
        )
        res = self.faceted_engine.execute(user_id, params)

        comp_dict = None
        if res.comparison:
            comp_dict = {
                "previous_total_amount": res.comparison.previous_total_amount,
                "delta_amount": res.comparison.delta_amount,
                "delta_percentage": res.comparison.delta_percentage,
                "trend": res.comparison.trend,
            }

        groups_dict = [
            {
                "key": g.key,
                "total_amount": g.total_amount,
                "count": g.count,
                "percentage_of_total": g.percentage_of_total,
            }
            for g in res.groups
        ]

        return {
            "status": "success",
            "query_metadata": res.query_metadata,
            "summary": res.summary,
            "comparison": comp_dict,
            "groups": groups_dict,
            "items": res.items,
        }

    def _dispatch_get_runway(self, user_id: UUID) -> Dict[str, Any]:
        runway = self.runway_service.calculate_runway(user_id)
        bills = [
            {
                "name": b.name,
                "target_amount": b.target_amount,
                "allocated_amount": b.allocated_amount,
                "days_until_due": b.days_until_due,
            }
            for b in runway.upcoming_bills
        ]
        return {
            "status": "success",
            "telemetry": {
                "operational_free_cash": runway.operational_free_cash,
                "daily_safe_runway": runway.daily_safe_runway,
                "days_remaining": runway.days_remaining,
                "health_status": runway.health_status,
                "upcoming_bills": bills,
                "today_spent": runway.today_spent,
            },
        }

    def _dispatch_simulate_purchase(self, user_id: UUID, arguments: Dict[str, Any]) -> Dict[str, Any]:
        validated = SimulatePurchaseArgs(**arguments)
        sim = self.runway_service.simulate_purchase(user_id, planned_amount=validated.planned_amount)
        return {
            "status": "success",
            "simulation": {
                "planned_amount": validated.planned_amount,
                "category_name": validated.category_name,
                "current_daily_runway": sim.current_daily_runway,
                "projected_daily_runway": sim.projected_daily_runway,
                "daily_drop_amount": sim.daily_drop_amount,
                "is_safe": sim.is_safe,
                "advice": sim.advice,
            },
        }

    def _dispatch_record_transaction(self, user_id: UUID, arguments: Dict[str, Any]) -> Dict[str, Any]:
        """Create a confirmation draft; never writes the ledger directly.

        The model proposes structured arguments, the semantic gate validates
        them against the user's own accounts and categories, and only an
        explicit user confirmation converts the draft into a transaction.
        """
        from rezekify.services.transaction_drafts import (
            DraftValidationError,
            create_draft,
            serialize_draft,
        )

        validated = RecordTransactionArgs(**arguments)
        try:
            draft = create_draft(
                self.db,
                user_id=user_id,
                action=validated.action,
                amount=validated.amount,
                account_name=validated.account_name or validated.from_account,
                category_name=validated.category_name,
                description=validated.description,
                to_account_name=validated.to_account_name or validated.to_account,
                source_channel="AI_AGENT",
            )
        except DraftValidationError as exc:
            self.db.rollback()
            return {"status": "error", "message": str(exc), "error": str(exc)}
        draft_dict = serialize_draft(self.db, draft)
        msg = (
            "Draf transaksi dibuat dan menunggu konfirmasi pengguna. "
            "Saldo dan buku besar belum berubah; jangan menyatakan transaksi sudah tercatat."
        )
        return {
            "status": "draft_created",
            "message": msg,
            "draft": draft_dict,
            "transaction": None,
        }

    def _dispatch_create_category(self, user_id: UUID, arguments: Dict[str, Any]) -> Dict[str, Any]:
        """Create a category deterministically for this user only.

        Idempotent on (user, name case-insensitive, type): calling it
        before record_transaction is always safe and never duplicates
        or touches another user's categories.
        """
        from rezekify.services.categories import (
            CategoryValidationError,
            create_category_idempotent,
        )

        validated = CreateCategoryArgs(**arguments)
        try:
            category, created = create_category_idempotent(
                self.db, user_id, validated.name, validated.category_type
            )
        except CategoryValidationError as exc:
            self.db.rollback()
            return {"status": "error", "message": str(exc), "error": str(exc)}
        cat_type = (
            category.category_type.value
            if isinstance(category.category_type, CategoryType)
            else str(category.category_type)
        )
        message = (
            f"Kategori '{category.name}' ({cat_type}) dibuat. "
            "Lanjutkan dengan record_transaction memakai kategori ini."
            if created
            else f"Kategori '{category.name}' ({cat_type}) sudah ada. "
            "Lanjutkan dengan record_transaction memakai kategori ini."
        )
        return {
            "status": "success",
            "created": created,
            "message": message,
            "category": {
                "id": str(category.id),
                "name": category.name,
                "category_type": cat_type,
            },
        }

    def _dispatch_create_account(self, user_id: UUID, arguments: Dict[str, Any]) -> Dict[str, Any]:
        """Create a zero-balance account deterministically for this user.

        Idempotent on exact case-insensitive name; similar names are
        refused with candidates so the agent asks instead of silently
        merging (BCA vs BCA Syariah). Never touches another user.
        """
        from rezekify.db.models import AccountType
        from rezekify.services.accounts import (
            AccountValidationError,
            SimilarAccountError,
            create_account_idempotent,
        )

        validated = CreateAccountArgs(**arguments)
        try:
            account, created = create_account_idempotent(
                self.db, user_id, validated.name, validated.account_type
            )
        except SimilarAccountError as exc:
            self.db.rollback()
            return {
                "status": "ambiguous",
                "message": str(exc),
                "error": str(exc),
                "similar_accounts": exc.candidates,
            }
        except AccountValidationError as exc:
            self.db.rollback()
            return {"status": "error", "message": str(exc), "error": str(exc)}
        acc_type = (
            account.account_type.value
            if isinstance(account.account_type, AccountType)
            else str(account.account_type)
        )
        message = (
            f"Akun '{account.name}' ({acc_type}) dibuat dengan saldo awal Rp0. "
            "Lanjutkan dengan record_transaction memakai akun ini bila pengguna "
            "meminta pencatatan; saldo sebenarnya bisa disesuaikan lewat aplikasi."
            if created
            else f"Akun '{account.name}' ({acc_type}) sudah ada. "
            "Lanjutkan dengan record_transaction memakai akun ini bila pengguna "
            "meminta pencatatan."
        )
        return {
            "status": "success",
            "created": created,
            "message": message,
            "account": {
                "id": str(account.id),
                "name": account.name,
                "account_type": acc_type,
                "current_balance": account.current_balance,
            },
        }

    def _dispatch_manage_vault(self, user_id: UUID, arguments: Dict[str, Any]) -> Dict[str, Any]:
        """Dispatches vault operations: deposit, pay_bill, toggle_lock, and check_status.

        ponytail: direct vault lookup by ilike name; upgrade to semantic vector search if alias resolution needed.
        """
        validated = ManageVaultArgs(**arguments)
        action = validated.action

        if action == "check_status":
            query = self.db.query(Vault).filter(Vault.user_id == user_id)
            if validated.vault_name:
                vault = query.filter(Vault.name.ilike(f"%{validated.vault_name.strip()}%")).first()
                if not vault:
                    return {"status": "error", "message": f"Vault '{validated.vault_name}' tidak ditemukan."}
                pct = int(round((vault.allocated_amount / vault.target_amount) * 100)) if vault.target_amount > 0 else 100
                return {
                    "status": "success",
                    "vault": {
                        "id": str(vault.id),
                        "name": vault.name,
                        "vault_type": vault.vault_type.value,
                        "allocated_amount": vault.allocated_amount,
                        "target_amount": vault.target_amount,
                        "percentage": pct,
                        "is_locked": vault.is_locked,
                        "target_date": vault.target_date.isoformat() if vault.target_date else None,
                    },
                }
            all_vaults = query.all()
            return {
                "status": "success",
                "vaults": [
                    {
                        "id": str(v.id),
                        "name": v.name,
                        "vault_type": v.vault_type.value,
                        "allocated_amount": v.allocated_amount,
                        "target_amount": v.target_amount,
                        "percentage": int(round((v.allocated_amount / v.target_amount) * 100)) if v.target_amount > 0 else 100,
                        "is_locked": v.is_locked,
                    }
                    for v in all_vaults
                ],
            }

        if action == "distribute":
            if not validated.amount or validated.amount <= 0:
                return {"status": "error", "message": "Nominal alokasi lump-sum (amount) harus lebih besar dari 0."}

            user_vaults = self.db.query(Vault).filter(Vault.user_id == user_id).all()
            if not user_vaults:
                return {"status": "error", "message": "Anda belum memiliki vault/pos alokasi aktif."}

            source_acc = None
            if validated.account_name:
                source_acc = (
                    self.db.query(Account)
                    .filter(Account.user_id == user_id, Account.is_active.is_(True), Account.name.ilike(f"%{validated.account_name.strip()}%"))
                    .first()
                )
                if not source_acc:
                    return {"status": "error", "message": f"Akun rekening '{validated.account_name}' tidak ditemukan."}
                if source_acc.current_balance < validated.amount:
                    return {
                        "status": "error",
                        "message": f"Saldo akun '{source_acc.name}' (Rp {source_acc.current_balance:,.0f}) tidak mencukupi untuk distribusi Rp {validated.amount:,.0f}.",
                    }

            strategy = validated.strategy or "priority_bills"
            if strategy == "proportional":
                alloc_tuples = calculate_proportional_distribution(user_vaults, validated.amount)
            else:
                alloc_tuples = calculate_priority_bills_distribution(user_vaults, validated.amount)

            if not alloc_tuples:
                return {"status": "error", "message": "Gagal menghitung alokasi distribusi dana."}

            vault_map = {cast(UUID, v.id): v for v in user_vaults}
            summary_parts = []
            for vid, amt in alloc_tuples:
                v = vault_map[vid]
                v.allocated_amount += amt
                v.is_locked = True
                summary_parts.append(f"{v.name} (+Rp {amt:,.0f})")

            self.db.commit()
            RunwayService.clear_cache(user_id=user_id)

            return {
                "status": "success",
                "message": f"Berhasil mendistribusikan Rp {validated.amount:,.0f} ke {len(alloc_tuples)} vault: {', '.join(summary_parts)}. Semua vault telah dikunci aman.",
                "distributed_amount": validated.amount,
                "vault_count": len(alloc_tuples),
            }

        if not validated.vault_name:
            return {"status": "error", "message": "Parameter 'vault_name' wajib diisi."}

        vault = (
            self.db.query(Vault)
            .filter(Vault.user_id == user_id, Vault.name.ilike(f"%{validated.vault_name.strip()}%"))
            .first()
        )
        if not vault:
            return {"status": "error", "message": f"Vault '{validated.vault_name}' tidak ditemukan."}

        if action == "deposit":
            if not validated.amount or validated.amount <= 0:
                return {"status": "error", "message": "Nominal deposit harus lebih besar dari 0."}
            if validated.account_name:
                acc = (
                    self.db.query(Account)
                    .filter(Account.user_id == user_id, Account.is_active.is_(True), Account.name.ilike(f"%{validated.account_name.strip()}%"))
                    .first()
                )
                if not acc:
                    return {
                        "status": "error",
                        "message": f"Akun rekening '{validated.account_name}' tidak ditemukan.",
                    }
                if acc.current_balance < validated.amount:
                    return {
                        "status": "error",
                        "message": f"Saldo akun '{acc.name}' (Rp {acc.current_balance:,.0f}) tidak mencukupi untuk deposit Rp {validated.amount:,.0f}.",
                    }

            vault.allocated_amount += validated.amount
            vault.is_locked = True
            self.db.commit()
            self.db.refresh(vault)
            RunwayService.clear_cache(user_id=user_id)
            pct = int(round((vault.allocated_amount / vault.target_amount) * 100)) if vault.target_amount > 0 else 100
            return {
                "status": "success",
                "message": f"Berhasil menabung Rp {validated.amount:,.0f} ke {vault.name}. Total terkumpul: Rp {vault.allocated_amount:,.0f} ({pct}%).",
                "vault": {
                    "id": str(vault.id),
                    "name": vault.name,
                    "allocated_amount": vault.allocated_amount,
                    "target_amount": vault.target_amount,
                    "is_locked": vault.is_locked,
                    "percentage": pct,
                },
            }

        elif action == "pay_bill":
            if validated.account_name:
                acc = (
                    self.db.query(Account)
                    .filter(Account.user_id == user_id, Account.is_active.is_(True), Account.name.ilike(f"%{validated.account_name.strip()}%"))
                    .first()
                )
                if not acc:
                    return {
                        "status": "error",
                        "message": f"Akun rekening '{validated.account_name}' tidak ditemukan.",
                    }
            else:
                acc = (
                    self.db.query(Account)
                    .filter(Account.user_id == user_id, Account.is_active.is_(True))
                    .order_by(Account.current_balance.desc())
                    .first()
                )
            if not acc:
                return {"status": "error", "message": "Akun sumber dana tidak ditemukan atau tidak tersedia."}

            pay_amount = validated.amount or vault.target_amount or vault.allocated_amount
            if not pay_amount or pay_amount <= 0:
                return {"status": "error", "message": "Nominal pembayaran tidak valid."}
            if acc.current_balance < pay_amount:
                return {
                    "status": "error",
                    "message": f"Saldo akun '{acc.name}' (Rp {acc.current_balance:,.0f}) tidak mencukupi untuk bayar tagihan Rp {pay_amount:,.0f}.",
                }

            cat = (
                self.db.query(Category)
                .filter(
                    Category.user_id == user_id,
                    Category.category_type == CategoryType.EXPENSE,
                    Category.name.ilike("%Tagihan%"),
                )
                .first()
            )
            if not cat:
                cat = Category(user_id=user_id, name="Tagihan", category_type=CategoryType.EXPENSE)
                self.db.add(cat)
                self.db.flush()

            tx = self.ledger_service.record_expense(
                user_id=user_id,
                account_id=acc.id,
                category_id=cat.id,
                amount=pay_amount,
                description=f"Pembayaran tagihan: {vault.name}",
                source_channel="AI_AGENT",
                vault_id=vault.id,
            )
            vault.allocated_amount = Decimal("0.00")
            if vault.target_date:
                vault.target_date = advance_one_month(vault.target_date)

            self.db.commit()
            self.db.refresh(vault)
            self.db.refresh(acc)
            self.db.refresh(tx)
            RunwayService.clear_cache(user_id=user_id)
            return {
                "status": "success",
                "message": f"Tagihan '{vault.name}' sebesar Rp {pay_amount:,.0f} berhasil dibayar melalui {acc.name}. Jatuh tempo diperbarui ke {vault.target_date.isoformat() if vault.target_date else '-'}.",
                "vault": {
                    "id": str(vault.id),
                    "name": vault.name,
                    "allocated_amount": vault.allocated_amount,
                    "target_date": vault.target_date.isoformat() if vault.target_date else None,
                    "is_locked": vault.is_locked,
                },
                "transaction_id": str(tx.id),
                "transaction": {
                    "id": str(tx.id),
                    "amount": pay_amount,
                    "account_name": acc.name,
                    "category_name": cat.name,
                    "description": tx.description,
                    "type": "EXPENSE",
                    "account_balance_after": acc.current_balance,
                },
            }

        elif action == "toggle_lock":
            if validated.lock_state is not None:
                vault.is_locked = validated.lock_state
            else:
                vault.is_locked = not vault.is_locked
            self.db.commit()
            self.db.refresh(vault)
            RunwayService.clear_cache(user_id=user_id)
            state_text = "terkunci" if vault.is_locked else "terbuka"
            return {
                "status": "success",
                "message": f"Vault '{vault.name}' sekarang {state_text}.",
                "vault": {
                    "id": str(vault.id),
                    "name": vault.name,
                    "is_locked": vault.is_locked,
                },
            }

        return {"status": "error", "message": f"Aksi '{action}' tidak dikenali."}


def execute_financial_tool(
    tool_name: str,
    arguments: Dict[str, Any],
    user_id: UUID,
    db: Session,
) -> Dict[str, Any]:
    """Execute a financial tool deterministically for the given user."""
    dispatcher = AgentToolDispatcher(db)
    return dispatcher.dispatch(user_id=user_id, tool_name=tool_name, arguments=arguments)
