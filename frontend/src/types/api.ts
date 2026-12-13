/**
 * TypeScript contracts matching rezekify REST API.
 */

export type AccountType = 'CASH' | 'BANK' | 'EWALLET' | 'LIABILITY';
export type VaultType = 'SAVINGS' | 'FIXED_BILL';
export type CategoryType = 'EXPENSE' | 'INCOME';
export type EntryType = 'DEBIT' | 'CREDIT';
export type HealthStatus = 'HEALTHY' | 'WARNING' | 'CRITICAL';
export type GuidanceTone = 'CRITICAL' | 'WARNING' | 'HEALTHY';

export interface SurvivalGuidance {
  headline: string;
  message: string;
  tactical_action: string;
  tone: GuidanceTone;
}

export interface User {
  id: string;
  email: string;
  full_name: string;
  telegram_chat_id?: number | null;
  is_admin?: boolean;
}

export type UserProfile = User;

export interface Category {
  id: string;
  name: string;
  category_type?: CategoryType | string;
  icon?: string;
  color?: string;
  monthly_budget?: number | null;
}

export interface CategoryCreateRequest {
  name: string;
  category_type?: CategoryType;
  icon?: string;
  color?: string;
  monthly_budget?: number | null;
}

export interface CategoryUpdateRequest {
  name?: string;
  category_type?: CategoryType;
  icon?: string;
  color?: string;
  monthly_budget?: number | null;
}

export interface Account {
  id: string;
  name: string;
  account_type: AccountType;
  current_balance: number;
  is_active: boolean;
}

export interface AccountUpdateRequest {
  name?: string;
  account_type?: AccountType;
}

export interface AccountAdjustBalanceRequest {
  actual_balance: string;
  notes?: string;
}

export interface Vault {
  id: string;
  name: string;
  vault_type: VaultType;
  target_amount: number;
  allocated_amount: number;
  target_date?: string | null;
  is_locked: boolean;
  last_paid_at?: string | null;
  last_paid_amount?: number | null;
}

export interface VaultCreateRequest {
  name: string;
  vault_type: VaultType;
  target_amount: number;
  allocated_amount?: number;
  target_date?: string | null;
  is_locked?: boolean;
}

export interface VaultUpdateRequest {
  name: string;
  target_amount: number;
  allocated_amount: number;
  target_date?: string | null;
}

export interface VaultDepositRequest {
  amount: number;
  source_account_id?: string | null;
}

export interface VaultPayBillRequest {
  account_id: string;
  category_id?: string | null;
  amount?: number | null;
  notes?: string | null;
}

export interface VaultPayBillResponse {
  vault: Vault;
  transaction: Transaction;
}

export type DistributionStrategy = 'PRIORITY_BILLS' | 'PROPORTIONAL' | 'CUSTOM';

export interface VaultAllocationItem {
  vault_id: string;
  amount: number;
}

export interface VaultDistributeRequest {
  total_amount: number;
  source_account_id?: string | null;
  allocations: VaultAllocationItem[];
}

export interface VaultDistributeResponse {
  total_allocated: number;
  source_account_id?: string | null;
  vaults: Vault[];
}

export interface UpcomingBill {
  name: string;
  target_amount: number;
  allocated_amount: number;
  target_date: string;
  days_until_due: number;
  vault_id?: string | null;
  last_paid_at?: string | null;
  last_paid_amount?: number | null;
}

export interface DashboardSummaryResponse {
  total_liquid_cash: number;
  vault_locked_cash: number;
  operational_free_cash: number;
  days_remaining: number;
  daily_safe_runway: number;
  today_spent?: number;
  safe_runway_threshold?: number;
  health_status: HealthStatus;
  upcoming_bills: UpcomingBill[];
  survival_guidance?: SurvivalGuidance;
  total_liability_debt?: number;
}

export interface LedgerEntry {
  id: string;
  account_id?: string | null;
  category_id?: string | null;
  vault_id?: string | null;
  entry_type: EntryType;
  amount: number;
}

export interface Transaction {
  id: string;
  description: string;
  source_channel: string;
  transaction_date: string;
  created_at?: string;
  raw_input_text?: string | null;
  receipt_image_url?: string | null;
  ledger_entries?: LedgerEntry[];
  amount?: number;
  type?: 'EXPENSE' | 'INCOME' | 'TRANSFER';
  category_name?: string | null;
  account_name?: string | null;
}

export interface PaginatedTransactionsResponse {
  items: Transaction[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
}

export interface TransactionFilterParams {
  account_id?: string;
  category_id?: string;
  search?: string;
  start_date?: string;
  end_date?: string;
  page?: number;
  page_size?: number;
}

export interface ChatResponse {
  reply: string;
}

export interface VoiceChatResponse {
  reply: string;
  transcription?: string;
}

export interface ReceiptExtractedData {
  action: string;
  amount: number;
  account_name?: string | null;
  category_name?: string | null;
  note?: string | null;
}

export interface DailySpendingItemModel {
  date: string;
  day_label: string;
  amount: number;
  safe_runway_threshold: number;
  is_over_budget: boolean;
}

export interface DailySpendingResponse {
  period: 'daily';
  daily_safe_runway: number;
  total_spent_in_period: number;
  items: DailySpendingItemModel[];
}

export interface CategorySpendingItemModel {
  category_id?: string | null;
  category_name: string;
  amount: number;
  percentage: number;
  color: string;
  budget_limit?: number | null;
  budget_spent_pct?: number | null;
  budget_status?: 'HEALTHY' | 'WARNING' | 'OVER_BUDGET' | null;
}

export type SpendingBreakdownItem = CategorySpendingItemModel;

export interface MonthlySpendingResponse {
  period: 'monthly';
  cycle_start_date: string;
  cycle_end_date: string;
  total_spent: number;
  items: CategorySpendingItemModel[];
}

export interface CashflowSummaryResponse {
  period: 'cashflow';
  cycle_start_date: string;
  cycle_end_date: string;
  total_income: number;
  total_expense: number;
  net_cashflow: number;
  savings_rate: number;
  status: 'HEALTHY' | 'WARNING' | 'CRITICAL';
}

export type SpendingBreakdownResponse =
  | DailySpendingResponse
  | MonthlySpendingResponse
  | CashflowSummaryResponse;

export interface TransactionCreateRequest {
  transaction_type: 'EXPENSE' | 'INCOME' | 'TRANSFER';
  amount: number;
  description: string;
  account_id?: string;
  category_id?: string;
  from_account_id?: string;
  to_account_id?: string;
  transaction_date?: string;
  source_channel?: string;
  vault_id?: string | null;
}

export interface TransactionUpdateRequest {
  transaction_type?: 'EXPENSE' | 'INCOME' | 'TRANSFER';
  amount: number;
  description: string;
  account_id?: string;
  category_id?: string;
  from_account_id?: string;
  to_account_id?: string;
  transaction_date?: string;
  vault_id?: string | null;
}

export type AIProviderType = 'SYSTEM' | 'CUSTOM';
export type AIProtocolType = 'OPENAI' | 'ANTHROPIC';

export interface TelegramSettingsResponse {
  is_connected: boolean;
  telegram_chat_id?: number | null;
  bot_username: string;
}

export interface BYOKKeySummary {
  id: string;
  label: string;
  key_hint: string;
  is_active: boolean;
}

export interface BYOKProfile {
  id: string;
  name: string;
  protocol: AIProtocolType;
  base_url: string;
  models: string[];
  active_key_id?: string | null;
  keys: BYOKKeySummary[];
}

export interface AvailableAIModel {
  source: AIProviderType;
  profile_id?: string | null;
  shared_model_id?: string | null;
  profile_name: string;
  model: string;
  label: string;
  capabilities?: string[];
}

export type AvailableModelOption = AvailableAIModel;

export interface SharedQuotaStatus {
  daily_limit: number;
  used_today: number;
  bonus_today: number;
  remaining_today: number;
  is_paused: boolean;
  is_global_cap_reached: boolean;
}

export interface BYOKKeyInput {
  id?: string | null;
  label: string;
  api_key?: string | null;
  is_active?: boolean;
}

export interface BYOKProfileInput {
  id?: string | null;
  name: string;
  protocol: AIProtocolType;
  base_url: string;
  models: string[];
  active_key_id?: string | null;
  keys: BYOKKeyInput[];
}

export interface AISettingsResponse {
  is_custom_ai_enabled: boolean;
  provider: AIProviderType;
  protocol?: AIProtocolType | null;
  base_url?: string | null;
  model: string;
  has_api_key: boolean;
  key_hint?: string | null;
  active_profile_id?: string | null;
  active_shared_model_id?: string | null;
  shared_quota?: SharedQuotaStatus | null;
  profiles?: BYOKProfile[];
  available_models?: AvailableAIModel[];
}

export interface UserProfileResponse {
  id: string;
  email: string;
  full_name: string;
  monthly_cycle_day: number;
  safe_runway_threshold: number;
  is_admin?: boolean;
}

export interface UserProfileUpdateRequest {
  full_name?: string;
  monthly_cycle_day?: number;
  safe_runway_threshold?: number;
}

export interface SettingsResponse {
  telegram: TelegramSettingsResponse;
  ai: AISettingsResponse;
  profile?: UserProfileResponse;
}

export interface AIKeyValidateRequest {
  protocol: AIProtocolType;
  base_url: string;
  api_key?: string;
  model?: string;
  profile_id?: string;
  key_id?: string;
}

export interface AIKeyValidateResponse {
  valid: boolean;
  message: string;
}

export interface ActiveModelSwitchRequest {
  provider: AIProviderType;
  profile_id?: string | null;
  shared_model_id?: string | null;
  model: string;
}

export interface AISettingsUpdateRequest {
  is_custom_ai_enabled: boolean;
  provider?: AIProviderType;
  protocol?: AIProtocolType | null;
  base_url?: string | null;
  model?: string | null;
  api_key?: string | null;
  active_profile_id?: string | null;
  profiles?: BYOKProfileInput[];
}

export interface TelegramUnlinkResponse {
  success: boolean;
  message: string;
}

export interface TelegramPairingCodeResponse {
  pairing_code: string;
}

export interface TransactionSummary {
  id: string;
  amount: number;
  account_name: string;
  category_name: string;
  description: string;
  type: string; // 'EXPENSE' | 'INCOME' | 'TRANSFER'
  account_balance_after?: number | null;
}

export interface TelemetrySnapshot {
  operational_free_cash: number;
  daily_safe_runway: number;
  days_remaining: number;
  health_status: 'HEALTHY' | 'WARNING' | 'CRITICAL';
}

export interface DraftSummary {
  id: string;
  action: string;
  type?: string | null;
  amount: number;
  account_name?: string | null;
  to_account_name?: string | null;
  category_name?: string | null;
  description?: string | null;
  status: 'PENDING' | 'CONFIRMED' | 'CANCELLED' | string;
  warnings?: string[];
  transaction_id?: string | null;
}

export interface DraftActionResponse {
  draft: DraftSummary;
  transaction?: TransactionSummary | null;
  telemetry?: TelemetrySnapshot | null;
}

export interface EnrichedChatResponse {
  reply: string;
  thought?: string | null;
  message_id?: string | null;
  transaction?: TransactionSummary | null;
  draft?: DraftSummary | null;
  telemetry?: TelemetrySnapshot | null;
  transcription?: string | null;
  traces?: Array<{ hop?: number; thought?: string; tool_name?: string; tool_args?: any; observation?: any }>;
  /** True when the Muse exhibition bridge could not answer and this reply is an honest fallback. */
  bridge_fallback?: boolean;
}

export interface ChatMessageItem {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  transaction_id?: string | null;
  transaction?: TransactionSummary | null;
  draft?: DraftSummary | null;
  metadata?: Record<string, any> | null;
  bridge_fallback?: boolean;
  created_at: string;
}

export interface ForgotPasswordRequest {
  email: string;
}

export interface ResetPasswordRequest {
  email: string;
  otp_code: string;
  new_password: string;
}

export interface GenericMessageResponse {
  message: string;
}

export type SharedAIProtocol = 'OPENAI' | 'ANTHROPIC' | 'GEMINI';
export type GuardrailMode = 'STRICT_FINANCE' | 'APP_ONLY';

export interface AdminActionResponse {
  success: boolean;
  message: string;
}

export interface SharedKeyCreateRequest {
  label?: string;
  api_key: string;
  is_enabled?: boolean;
}

export interface SharedKeyUpdateRequest {
  label?: string;
  is_enabled?: boolean;
  reset_cooldown?: boolean;
  api_key?: string;
}

export interface SharedKeyResponse {
  id: string;
  provider_id: string;
  label: string;
  key_hint: string;
  is_enabled: boolean;
  is_in_cooldown: boolean;
  cooldown_remaining_seconds: number;
  cooldown_until?: string | null;
  failure_count: number;
  last_error?: string | null;
  last_used_at?: string | null;
  created_at: string;
}

export interface SharedModelCreateRequest {
  model_name: string;
  display_name: string;
  supports_text?: boolean;
  supports_vision?: boolean;
  supports_audio?: boolean;
  priority?: number;
  is_enabled?: boolean;
  is_user_selectable?: boolean;
}

export interface SharedModelUpdateRequest {
  model_name?: string;
  display_name?: string;
  supports_text?: boolean;
  supports_vision?: boolean;
  supports_audio?: boolean;
  priority?: number;
  is_enabled?: boolean;
  is_user_selectable?: boolean;
}

export interface SharedModelResponse {
  id: string;
  provider_id: string;
  model_name: string;
  display_name: string;
  supports_text: boolean;
  supports_vision: boolean;
  supports_audio: boolean;
  priority: number;
  is_enabled: boolean;
  is_user_selectable: boolean;
  created_at: string;
}

export interface SharedProviderCreateRequest {
  name: string;
  protocol: SharedAIProtocol;
  base_url?: string | null;
  priority?: number;
  is_enabled?: boolean;
}

export interface SharedProviderUpdateRequest {
  name?: string;
  protocol?: SharedAIProtocol;
  base_url?: string | null;
  priority?: number;
  is_enabled?: boolean;
}

export interface SharedProviderResponse {
  id: string;
  name: string;
  protocol: SharedAIProtocol;
  base_url?: string | null;
  priority: number;
  is_enabled: boolean;
  created_at: string;
  updated_at: string;
  keys: SharedKeyResponse[];
  models: SharedModelResponse[];
}

export interface SharedProviderTestRequest {
  key_id?: string | null;
  model_id?: string | null;
  model_name?: string | null;
}

export interface SharedProviderTestResponse {
  valid: boolean;
  message: string;
  provider_id: string;
  key_id?: string | null;
  model_name?: string | null;
}

export interface DiscoveredModelItem {
  model_name: string;
  display_name: string;
  is_free?: boolean | null;
  free_tier_label: string;
  supports_text: boolean;
  supports_vision: boolean;
  supports_audio: boolean;
  already_registered: boolean;
  context_length?: number | null;
}

export interface SharedProviderDiscoverResponse {
  provider_id: string;
  protocol: SharedAIProtocol;
  pricing_available: boolean;
  models: DiscoveredModelItem[];
}

export interface SharedModelBatchCreateResponse {
  created: SharedModelResponse[];
  skipped_existing: string[];
}

export interface PlatformAIConfigResponse {
  is_shared_ai_paused: boolean;
  user_daily_shared_quota: number;
  global_daily_shared_cap: number;
  burst_chat_per_minute: number;
  burst_media_per_minute: number;
  burst_byok_per_minute: number;
  guardrail_mode: GuardrailMode;
  updated_at: string;
}

export interface PlatformAIConfigUpdateRequest {
  is_shared_ai_paused?: boolean;
  user_daily_shared_quota?: number;
  global_daily_shared_cap?: number;
  burst_chat_per_minute?: number;
  burst_media_per_minute?: number;
  burst_byok_per_minute?: number;
  guardrail_mode?: GuardrailMode;
}

export interface ProviderHealthSummary {
  id: string;
  name: string;
  protocol: SharedAIProtocol;
  priority: number;
  is_enabled: boolean;
  healthy_keys_count: number;
  cooldown_keys_count: number;
  disabled_keys_count: number;
  enabled_models_count: number;
  total_models_count: number;
  max_cooldown_remaining_seconds: number;
}

export interface AdminAuditLogItem {
  id: string;
  admin_user_id?: string | null;
  admin_email?: string | null;
  action: string;
  target_type?: string | null;
  target_id?: string | null;
  details?: Record<string, unknown> | null;
  created_at: string;
}

export interface AdminOverviewResponse {
  usage_date: string;
  is_shared_ai_paused: boolean;
  requests_today: number;
  global_daily_cap: number;
  guardrail_blocked_today: number;
  rate_limited_today: number;
  healthy_keys_count: number;
  cooldown_keys_count: number;
  disabled_keys_count: number;
  providers: ProviderHealthSummary[];
  admin_audit_logs: AdminAuditLogItem[];
}

export interface AdminUserItemResponse {
  id: string;
  email: string;
  full_name: string;
  is_admin: boolean;
  custom_daily_ai_limit?: number | null;
  used_today: number;
  bonus_today: number;
  effective_limit: number;
  remaining_today: number;
  guardrail_blocked_today: number;
  rate_limited_today: number;
  created_at?: string | null;
}

export interface AdminUsersListResponse {
  items: AdminUserItemResponse[];
  total: number;
  usage_date: string;
}

export interface AdminUserQuotaUpdateRequest {
  bonus_delta?: number | null;
  reset_today_usage?: boolean;
  custom_daily_ai_limit?: number | null;
  is_admin?: boolean | null;
}



