import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AdminPage } from '../pages/AdminPage';
import { ProviderModal } from '../components/admin/ProviderModal';
import { Sidebar } from '../components/Sidebar';
import { AdminRoute } from '../App';
import { ToastProvider } from '../context/ToastContext';
import * as adminApi from '../services/adminApi';
import * as AuthContext from '../context/AuthContext';
import type {
  AdminOverviewResponse,
  AdminUsersListResponse,
  PlatformAIConfigResponse,
  SharedProviderResponse,
  User,
} from '../types/api';

vi.mock('../services/adminApi', () => ({
  getAdminOverview: vi.fn(),
  listSharedProviders: vi.fn(),
  createSharedProvider: vi.fn(),
  updateSharedProvider: vi.fn(),
  deleteSharedProvider: vi.fn(),
  addSharedKey: vi.fn(),
  updateSharedKey: vi.fn(),
  deleteSharedKey: vi.fn(),
  addSharedModel: vi.fn(),
  updateSharedModel: vi.fn(),
  deleteSharedModel: vi.fn(),
  testSharedProvider: vi.fn(),
  getPlatformConfig: vi.fn(),
  updatePlatformConfig: vi.fn(),
  listAdminUsers: vi.fn(),
  updateAdminUserQuota: vi.fn(),
  discoverProviderModels: vi.fn(),
  batchAddSharedModels: vi.fn(),
}));

const adminUser: User = {
  id: 'admin-1',
  email: 'admin@rezekify.id',
  full_name: 'Admin Pameran',
  telegram_chat_id: null,
  is_admin: true,
};

const regularUser: User = {
  id: 'user-2',
  email: 'budi@rezekify.id',
  full_name: 'Budi Santoso',
  telegram_chat_id: null,
  is_admin: false,
};

const sampleProvider: SharedProviderResponse = {
  id: 'prov-1',
  name: 'Gemini Utama',
  protocol: 'GEMINI',
  base_url: null,
  priority: 10,
  is_enabled: true,
  created_at: '2026-12-10T01:00:00Z',
  updated_at: '2026-12-10T01:00:00Z',
  keys: [
    {
      id: 'key-1',
      provider_id: 'prov-1',
      label: 'Kunci Utama',
      key_hint: '...9999',
      is_enabled: true,
      is_in_cooldown: true,
      cooldown_remaining_seconds: 45,
      cooldown_until: '2026-12-10T02:00:00Z',
      failure_count: 2,
      last_error: 'HTTP 429: Rate limit',
      last_used_at: '2026-12-10T01:55:00Z',
      created_at: '2026-12-10T01:00:00Z',
    },
  ],
  models: [
    {
      id: 'model-1',
      provider_id: 'prov-1',
      model_name: 'gemini-2.5-flash',
      display_name: 'Gemini 2.5 Flash',
      supports_text: true,
      supports_vision: true,
      supports_audio: false,
      priority: 10,
      is_enabled: true,
      is_user_selectable: true,
      created_at: '2026-12-10T01:00:00Z',
    },
  ],
};

const sampleConfig: PlatformAIConfigResponse = {
  is_shared_ai_paused: false,
  user_daily_shared_quota: 30,
  global_daily_shared_cap: 2000,
  burst_chat_per_minute: 10,
  burst_media_per_minute: 3,
  burst_byok_per_minute: 20,
  guardrail_mode: 'STRICT_FINANCE',
  updated_at: '2026-12-10T01:00:00Z',
};

const sampleOverview: AdminOverviewResponse = {
  usage_date: '2026-12-10',
  is_shared_ai_paused: false,
  requests_today: 142,
  global_daily_cap: 2000,
  guardrail_blocked_today: 7,
  rate_limited_today: 3,
  healthy_keys_count: 2,
  cooldown_keys_count: 1,
  disabled_keys_count: 0,
  providers: [
    {
      id: 'prov-1',
      name: 'Gemini Utama',
      protocol: 'GEMINI',
      priority: 10,
      is_enabled: true,
      healthy_keys_count: 0,
      cooldown_keys_count: 1,
      disabled_keys_count: 0,
      enabled_models_count: 1,
      total_models_count: 1,
      max_cooldown_remaining_seconds: 45,
    },
  ],
  admin_audit_logs: [
    {
      id: 'log-1',
      admin_user_id: 'admin-1',
      admin_email: 'admin@rezekify.id',
      action: 'UPDATE_PLATFORM_CONFIG',
      target_type: 'platform_ai_config',
      target_id: '1',
      details: { user_daily_shared_quota: 30 },
      created_at: '2026-12-10T01:30:00Z',
    },
  ],
};

const sampleUsers: AdminUsersListResponse = {
  usage_date: '2026-12-10',
  total: 2,
  items: [
    {
      id: 'admin-1',
      email: 'admin@rezekify.id',
      full_name: 'Admin Pameran',
      is_admin: true,
      custom_daily_ai_limit: null,
      used_today: 5,
      bonus_today: 0,
      effective_limit: 30,
      remaining_today: 25,
      guardrail_blocked_today: 0,
      rate_limited_today: 0,
      created_at: '2026-12-01T00:00:00Z',
    },
    {
      id: 'user-2',
      email: 'budi@rezekify.id',
      full_name: 'Budi Santoso',
      is_admin: false,
      custom_daily_ai_limit: null,
      used_today: 28,
      bonus_today: 0,
      effective_limit: 30,
      remaining_today: 2,
      guardrail_blocked_today: 1,
      rate_limited_today: 2,
      created_at: '2026-12-02T00:00:00Z',
    },
  ],
};

function renderAdminPage() {
  return render(
    <MemoryRouter initialEntries={['/admin']}>
      <ToastProvider>
        <Routes>
          <Route path="/admin" element={<AdminPage />} />
          <Route path="/dashboard" element={<div>Halaman Dashboard</div>} />
        </Routes>
      </ToastProvider>
    </MemoryRouter>
  );
}

describe('Admin Panel, AdminRoute & Sidebar Guard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(AuthContext, 'useAuth').mockReturnValue({
      user: adminUser,
      token: 'tok-admin',
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      register: vi.fn(),
      logout: vi.fn(),
    });
    vi.mocked(adminApi.getAdminOverview).mockResolvedValue(sampleOverview);
    vi.mocked(adminApi.listSharedProviders).mockResolvedValue([sampleProvider]);
    vi.mocked(adminApi.getPlatformConfig).mockResolvedValue(sampleConfig);
    vi.mocked(adminApi.listAdminUsers).mockResolvedValue(sampleUsers);
  });

  it('shows Panel Admin button in Sidebar only when user.is_admin is true and safely handles missing router', () => {
    const onOpenAdmin = vi.fn();
    const { rerender } = render(
      <Sidebar
        activeView="overview"
        onViewChange={vi.fn()}
        user={regularUser}
        onLogout={vi.fn()}
        onOpenAdmin={onOpenAdmin}
      />
    );
    expect(screen.queryByRole('button', { name: /Panel Admin/i })).not.toBeInTheDocument();

    rerender(
      <Sidebar
        activeView="overview"
        onViewChange={vi.fn()}
        user={adminUser}
        onLogout={vi.fn()}
        onOpenAdmin={onOpenAdmin}
      />
    );
    const adminBtn = screen.getByRole('button', { name: /Panel Admin/i });
    expect(adminBtn.tagName).toBe('BUTTON');
    fireEvent.click(adminBtn);
    expect(onOpenAdmin).toHaveBeenCalledTimes(1);
  });

  it('AdminRoute redirects non-admin to /dashboard, unauthenticated to /login, and allows admin', () => {
    vi.spyOn(AuthContext, 'useAuth').mockReturnValue({
      user: regularUser,
      token: 'tok-user',
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      register: vi.fn(),
      logout: vi.fn(),
    });

    const { unmount } = render(
      <MemoryRouter initialEntries={['/admin']}>
        <Routes>
          <Route
            path="/admin"
            element={
              <AdminRoute>
                <div>Rahasia Admin</div>
              </AdminRoute>
            }
          />
          <Route path="/dashboard" element={<div>Redirect Dashboard</div>} />
          <Route path="/login" element={<div>Redirect Login</div>} />
        </Routes>
      </MemoryRouter>
    );
    expect(screen.getByText('Redirect Dashboard')).toBeInTheDocument();
    expect(screen.queryByText('Rahasia Admin')).not.toBeInTheDocument();
    unmount();

    vi.spyOn(AuthContext, 'useAuth').mockReturnValue({
      user: null,
      token: null,
      isAuthenticated: false,
      isLoading: false,
      login: vi.fn(),
      register: vi.fn(),
      logout: vi.fn(),
    });
    const { unmount: unmount2 } = render(
      <MemoryRouter initialEntries={['/admin']}>
        <Routes>
          <Route
            path="/admin"
            element={
              <AdminRoute>
                <div>Rahasia Admin</div>
              </AdminRoute>
            }
          />
          <Route path="/login" element={<div>Redirect Login</div>} />
        </Routes>
      </MemoryRouter>
    );
    expect(screen.getByText('Redirect Login')).toBeInTheDocument();
    unmount2();

    vi.spyOn(AuthContext, 'useAuth').mockReturnValue({
      user: adminUser,
      token: 'tok-admin',
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      register: vi.fn(),
      logout: vi.fn(),
    });
    render(
      <MemoryRouter initialEntries={['/admin']}>
        <Routes>
          <Route
            path="/admin"
            element={
              <AdminRoute>
                <div>Rahasia Admin</div>
              </AdminRoute>
            }
          />
        </Routes>
      </MemoryRouter>
    );
    expect(screen.getByText('Rahasia Admin')).toBeInTheDocument();
  });

  it('renders AdminPage header, 3 tabs, and navigates back to Dashboard', async () => {
    renderAdminPage();

    expect(await screen.findByText('Panel Admin Rezekify')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Provider & Model Shared/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Kuota & Rate Limit/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Monitor Pameran & User/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Kembali ke Dashboard/i }));
    expect(await screen.findByText('Halaman Dashboard')).toBeInTheDocument();
  });

  it('manages Shared Providers, API keys, models, and live connection test in Tab 1', async () => {
    vi.mocked(adminApi.testSharedProvider).mockResolvedValue({
      valid: true,
      message: 'Koneksi ke endpoint GEMINI berhasil diverifikasi.',
      provider_id: 'prov-1',
      key_id: 'key-1',
      model_name: 'gemini-2.5-flash',
    });
    vi.mocked(adminApi.updateSharedKey).mockResolvedValue({
      ...sampleProvider.keys[0],
      is_in_cooldown: false,
      cooldown_remaining_seconds: 0,
      failure_count: 0,
      last_error: null,
    });
    vi.mocked(adminApi.addSharedKey).mockResolvedValue({
      id: 'key-2',
      provider_id: 'prov-1',
      label: 'Cadangan',
      key_hint: '...4321',
      is_enabled: true,
      is_in_cooldown: false,
      cooldown_remaining_seconds: 0,
      failure_count: 0,
      created_at: '2026-12-10T02:00:00Z',
    });
    vi.mocked(adminApi.addSharedModel).mockResolvedValue({
      id: 'model-2',
      provider_id: 'prov-1',
      model_name: 'gemini-2.5-pro',
      display_name: 'Gemini 2.5 Pro',
      supports_text: true,
      supports_vision: true,
      supports_audio: true,
      priority: 20,
      is_enabled: true,
      is_user_selectable: true,
      created_at: '2026-12-10T02:00:00Z',
    });
    vi.mocked(adminApi.createSharedProvider).mockResolvedValue({
      ...sampleProvider,
      id: 'prov-2',
      name: 'OpenAI Backup',
      protocol: 'OPENAI',
      base_url: 'https://api.openai.com/v1',
      keys: [],
      models: [],
    });
    vi.mocked(adminApi.deleteSharedKey).mockResolvedValue({ success: true, message: 'Dihapus' });

    renderAdminPage();

    expect(await screen.findByText('Gemini Utama')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Buka detail provider Gemini Utama/i }));
    expect(screen.getByText('...9999')).toBeInTheDocument();
    expect(screen.getByText(/Cooldown \(45 dtk\)/i)).toBeInTheDocument();

    // Test connection inline
    fireEvent.click(screen.getByRole('button', { name: /Uji Koneksi/i }));
    await waitFor(() => {
      expect(adminApi.testSharedProvider).toHaveBeenCalledWith('prov-1', {});
      expect(screen.getByText('Koneksi ke endpoint GEMINI berhasil diverifikasi.')).toBeInTheDocument();
    });

    // Reset Cooldown
    fireEvent.click(screen.getByRole('button', { name: /Reset Cooldown/i }));
    await waitFor(() => {
      expect(adminApi.updateSharedKey).toHaveBeenCalledWith('key-1', { reset_cooldown: true });
    });

    // Add Key
    fireEvent.change(screen.getByLabelText(/Label Kunci Baru/i), { target: { value: 'Cadangan' } });
    fireEvent.change(screen.getByLabelText(/Nilai Kunci API Baru/i), { target: { value: 'AIzaTestKey4321' } });
    fireEvent.click(screen.getByRole('button', { name: /Tambah Kunci/i }));
    await waitFor(() => {
      expect(adminApi.addSharedKey).toHaveBeenCalledWith('prov-1', {
        label: 'Cadangan',
        api_key: 'AIzaTestKey4321',
        is_enabled: true,
      });
    });

    // Add Model
    fireEvent.change(screen.getByLabelText(/Kode Model/i), { target: { value: 'gemini-2.5-pro' } });
    fireEvent.change(screen.getByLabelText(/Nama Tampilan Model/i), { target: { value: 'Gemini 2.5 Pro' } });
    fireEvent.click(screen.getByRole('button', { name: /Tambah Model/i }));
    await waitFor(() => {
      expect(adminApi.addSharedModel).toHaveBeenCalledWith(
        'prov-1',
        expect.objectContaining({
          model_name: 'gemini-2.5-pro',
          display_name: 'Gemini 2.5 Pro',
          supports_text: true,
        })
      );
    });

    // Two-step delete key
    fireEvent.click(screen.getByRole('button', { name: /Hapus kunci Kunci Utama/i }));
    fireEvent.click(screen.getByRole('button', { name: /Konfirmasi Hapus Kunci/i }));
    await waitFor(() => {
      expect(adminApi.deleteSharedKey).toHaveBeenCalledWith('key-1');
    });

    // Open ProviderModal and create OpenAI provider
    fireEvent.click(screen.getByRole('button', { name: /Tambah Provider/i }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).not.toHaveAttribute('data-dismissable');

    fireEvent.change(within(dialog).getByLabelText(/Nama Provider/i), { target: { value: 'OpenAI Backup' } });
    fireEvent.click(within(dialog).getByRole('radio', { name: 'OPENAI' }));
    fireEvent.change(within(dialog).getByLabelText(/Alamat URL Dasar/i), {
      target: { value: 'https://api.openai.com/v1' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /Simpan Provider/i }));

    await waitFor(() => {
      expect(adminApi.createSharedProvider).toHaveBeenCalledWith({
        name: 'OpenAI Backup',
        protocol: 'OPENAI',
        base_url: 'https://api.openai.com/v1',
        priority: 100,
        is_enabled: true,
      });
    });
  });

  it('ProviderModal complies with APP_MODAL_PROPS non-dismissable guardrail', () => {
    const onClose = vi.fn();
    render(
      <ProviderModal
        isOpen={true}
        onClose={onClose}
        onSaved={vi.fn()}
      />
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog).not.toHaveAttribute('data-dismissable');
    expect(document.querySelector('.backdrop-blur-md')).toHaveClass('pointer-events-none');
    fireEvent.pointerDown(document.body);
    fireEvent.click(document.body);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('toggles emergency pause and updates quota & burst config in Tab 2', async () => {
    vi.mocked(adminApi.updatePlatformConfig).mockResolvedValue({
      ...sampleConfig,
      is_shared_ai_paused: true,
      user_daily_shared_quota: 50,
      global_daily_shared_cap: 0,
      guardrail_mode: 'APP_ONLY',
    });

    renderAdminPage();
    await screen.findByText('Panel Admin Rezekify');

    fireEvent.click(screen.getByRole('tab', { name: /Kuota & Rate Limit/i }));

    const pauseSwitch = screen.getByRole('switch', { name: /Jeda Shared AI Sementara/i });
    fireEvent.click(pauseSwitch);

    fireEvent.change(screen.getByLabelText(/Kuota Harian Per Pengguna/i), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText(/Batas Total Harian Global/i), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText(/Mode Guardrail/i), { target: { value: 'APP_ONLY' } });

    fireEvent.click(screen.getByRole('button', { name: /Simpan Konfigurasi/i }));

    await waitFor(() => {
      expect(adminApi.updatePlatformConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          is_shared_ai_paused: true,
          user_daily_shared_quota: 50,
          global_daily_shared_cap: 0,
          guardrail_mode: 'APP_ONLY',
        })
      );
      expect(screen.getByText(/Konfigurasi platform berhasil disimpan/i)).toBeInTheDocument();
    });
  });

  it('displays metrics, searches users, updates quotas (+10/reset/custom), and protects self-demote in Tab 3', async () => {
    vi.mocked(adminApi.updateAdminUserQuota).mockResolvedValue({
      ...sampleUsers.items[1],
      bonus_today: 10,
      effective_limit: 40,
      remaining_today: 12,
    });

    renderAdminPage();
    await screen.findByText('Panel Admin Rezekify');

    fireEvent.click(screen.getByRole('tab', { name: /Monitor Pameran & User/i }));

    expect(await screen.findByText('142')).toBeInTheDocument();
    expect(screen.getByText('Budi Santoso')).toBeInTheDocument();
    expect(screen.getByText('UPDATE_PLATFORM_CONFIG')).toBeInTheDocument();

    // Self-demote protection: current admin's role toggle is disabled
    const selfRow = screen.getByTestId('admin-user-row-admin-1');
    const selfToggle = within(selfRow).getByRole('button', { name: /Cabut Admin/i });
    expect(selfToggle).toBeDisabled();

    // Other user's actions work
    const budiRow = screen.getByTestId('admin-user-row-user-2');
    fireEvent.click(within(budiRow).getByRole('button', { name: /\+10 Kuota/i }));
    await waitFor(() => {
      expect(adminApi.updateAdminUserQuota).toHaveBeenCalledWith('user-2', { bonus_delta: 10 });
    });

    fireEvent.click(within(budiRow).getByRole('button', { name: /Reset Hari Ini/i }));
    await waitFor(() => {
      expect(adminApi.updateAdminUserQuota).toHaveBeenCalledWith('user-2', { reset_today_usage: true });
    });

    // Atur Batas inline editor
    fireEvent.click(within(budiRow).getByRole('button', { name: /Atur Batas/i }));
    const limitInput = within(budiRow).getByLabelText(/Batas harian khusus/i);
    fireEvent.change(limitInput, { target: { value: '100' } });
    fireEvent.click(within(budiRow).getByRole('button', { name: /Simpan Batas/i }));
    await waitFor(() => {
      expect(adminApi.updateAdminUserQuota).toHaveBeenCalledWith('user-2', { custom_daily_ai_limit: 100 });
    });

    // Search users
    const searchInput = screen.getByPlaceholderText(/Cari nama atau email/i);
    fireEvent.change(searchInput, { target: { value: 'budi' } });
    fireEvent.click(screen.getByRole('button', { name: /^Cari$/i }));
    await waitFor(() => {
      expect(adminApi.listAdminUsers).toHaveBeenCalledWith('budi');
    });
  });

  it('discovers models, filters Gratis/Semua/Visi/Suara, toggles capabilities in preview, and batch-imports selected models', async () => {
    vi.mocked(adminApi.discoverProviderModels).mockResolvedValue({
      provider_id: 'prov-1',
      protocol: 'GEMINI',
      pricing_available: true,
      models: [
        {
          model_name: 'gemini-2.5-flash',
          display_name: 'Gemini 2.5 Flash',
          is_free: true,
          free_tier_label: 'Gratis',
          supports_text: true,
          supports_vision: true,
          supports_audio: false,
          already_registered: true,
          context_length: 1000000,
        },
        {
          model_name: 'meta-llama/llama-4-scout:free',
          display_name: 'Llama 4 Scout Free',
          is_free: true,
          free_tier_label: 'Gratis',
          supports_text: true,
          supports_vision: false,
          supports_audio: false,
          already_registered: false,
          context_length: 131072,
        },
        {
          model_name: 'whisper-large-v3',
          display_name: 'Whisper Large v3',
          is_free: false,
          free_tier_label: 'Berbayar',
          supports_text: false,
          supports_vision: false,
          supports_audio: true,
          already_registered: false,
          context_length: null,
        },
      ],
    });
    vi.mocked(adminApi.batchAddSharedModels).mockResolvedValue({
      created: [
        {
          id: 'model-new-1',
          provider_id: 'prov-1',
          model_name: 'meta-llama/llama-4-scout:free',
          display_name: 'Llama 4 Scout Free',
          supports_text: true,
          supports_vision: true,
          supports_audio: false,
          priority: 50,
          is_enabled: true,
          is_user_selectable: true,
          created_at: '2026-12-10T02:00:00Z',
        },
      ],
      skipped_existing: [],
    });

    renderAdminPage();
    expect(await screen.findByText('Gemini Utama')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Lacak Model/i }));
    const dialog = await screen.findByRole('dialog');

    await waitFor(() => {
      expect(adminApi.discoverProviderModels).toHaveBeenCalledWith('prov-1');
    });

    // Default filter should be Gratis since free models exist
    expect(within(dialog).getByRole('button', { name: /^Gratis \(\d+\)$/i })).toHaveAttribute('aria-pressed', 'true');
    expect(within(dialog).getByText('Llama 4 Scout Free')).toBeInTheDocument();
    expect(within(dialog).getByText('Sudah Terdaftar')).toBeInTheDocument();
    expect(within(dialog).queryByText('Whisper Large v3')).not.toBeInTheDocument();

    // Already registered checkbox is disabled
    const registeredCheckbox = within(dialog).getByRole('checkbox', { name: /Pilih model Gemini 2.5 Flash/i });
    expect(registeredCheckbox).toBeDisabled();

    // Switch to Suara filter -> Whisper Large v3 visible
    fireEvent.click(within(dialog).getByRole('button', { name: /^Suara \(\d+\)$/i }));
    expect(within(dialog).getByText('Whisper Large v3')).toBeInTheDocument();
    expect(within(dialog).queryByText('Llama 4 Scout Free')).not.toBeInTheDocument();

    // Switch to Visi filter -> Gemini 2.5 Flash visible
    fireEvent.click(within(dialog).getByRole('button', { name: /^Visi \(\d+\)$/i }));
    expect(within(dialog).getByText('Gemini 2.5 Flash')).toBeInTheDocument();
    expect(within(dialog).queryByText('Whisper Large v3')).not.toBeInTheDocument();

    // Switch to Semua -> search for scout -> toggle Visi capability on row -> select via Pilih Semua Gratis -> batch import
    fireEvent.click(within(dialog).getByRole('button', { name: /^Semua \(\d+\)$/i }));
    fireEvent.change(within(dialog).getByLabelText(/Cari model/i), { target: { value: 'scout' } });
    expect(within(dialog).queryByText('Whisper Large v3')).not.toBeInTheDocument();

    const scoutRow = within(dialog).getByTestId('discover-row-meta-llama/llama-4-scout:free');
    const visiToggle = within(scoutRow).getByRole('button', { name: /^Visi$/i });
    expect(visiToggle).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(visiToggle);
    expect(visiToggle).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(within(dialog).getByRole('button', { name: /Pilih Semua Gratis/i }));
    fireEvent.change(within(dialog).getByLabelText(/Prioritas/i), { target: { value: '50' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /Tambahkan Model Terpilih \(1\)/i }));

    await waitFor(() => {
      expect(adminApi.batchAddSharedModels).toHaveBeenCalledWith('prov-1', [
        {
          model_name: 'meta-llama/llama-4-scout:free',
          display_name: 'Llama 4 Scout Free',
          supports_text: true,
          supports_vision: true,
          supports_audio: false,
          priority: 50,
          is_enabled: true,
          is_user_selectable: true,
        },
      ]);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('shows error banner on discovery failure and retries on Muat Ulang', async () => {
    vi.mocked(adminApi.discoverProviderModels)
      .mockRejectedValueOnce(new Error('Kunci API ditolak oleh layanan AI karena tidak valid.'))
      .mockResolvedValueOnce({
        provider_id: 'prov-1',
        protocol: 'OPENAI',
        pricing_available: false,
        models: [
          {
            model_name: 'gpt-4o-mini',
            display_name: 'GPT-4o Mini',
            is_free: null,
            free_tier_label: 'Standar / Tidak tersedia',
            supports_text: true,
            supports_vision: true,
            supports_audio: false,
            already_registered: false,
            context_length: 128000,
          },
        ],
      });

    renderAdminPage();
    await screen.findByText('Gemini Utama');
    fireEvent.click(screen.getByRole('button', { name: /Lacak Model/i }));

    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      /Kunci API ditolak oleh layanan AI/i
    );

    fireEvent.click(within(dialog).getByRole('button', { name: /Muat Ulang/i }));
    expect(await within(dialog).findByText('GPT-4o Mini')).toBeInTheDocument();
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('defaults DiscoverModelsModal filter to Semua when no model is marked free', async () => {
    vi.mocked(adminApi.discoverProviderModels).mockResolvedValue({
      provider_id: 'prov-1',
      protocol: 'OPENAI',
      pricing_available: false,
      models: [
        {
          model_name: 'gpt-4o-mini',
          display_name: 'GPT-4o Mini',
          is_free: null,
          free_tier_label: 'Standar / Tidak tersedia',
          supports_text: true,
          supports_vision: true,
          supports_audio: false,
          already_registered: false,
          context_length: 128000,
        },
      ],
    });

    renderAdminPage();
    await screen.findByText('Gemini Utama');
    fireEvent.click(screen.getByRole('button', { name: /Lacak Model/i }));

    const dialog = await screen.findByRole('dialog');
    await waitFor(() => {
      expect(within(dialog).getByText('GPT-4o Mini')).toBeInTheDocument();
    });
    expect(within(dialog).getByRole('button', { name: /^Semua \(\d+\)$/i })).toHaveAttribute('aria-pressed', 'true');
  });

  it('filters Daftar Model by category, toggles Visi/Suara directly on saved models, and auto-infers capabilities in manual form', async () => {
    const multiModelProvider: SharedProviderResponse = {
      ...sampleProvider,
      models: [
        ...sampleProvider.models,
        {
          id: 'model-audio',
          provider_id: 'prov-1',
          model_name: 'whisper-large-v3',
          display_name: 'Whisper Large v3',
          supports_text: false,
          supports_vision: false,
          supports_audio: true,
          priority: 20,
          is_enabled: true,
          is_user_selectable: true,
          created_at: '2026-12-10T01:05:00Z',
        },
      ],
    };
    vi.mocked(adminApi.listSharedProviders).mockResolvedValue([multiModelProvider]);
    vi.mocked(adminApi.updateSharedModel).mockResolvedValue({
      ...multiModelProvider.models[0],
      supports_audio: true,
    });

    renderAdminPage();
    expect(await screen.findByText('Gemini Utama')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Buka detail provider Gemini Utama/i }));
    expect(await screen.findByText('Whisper Large v3')).toBeInTheDocument();

    // Filter category chips in Daftar Model
    const modelsHeading = screen.getByText(/Daftar Model \(2\)/i);
    const modelsPanel = modelsHeading.closest('div')!;
    fireEvent.click(within(modelsPanel).getByRole('button', { name: /^Suara \(1\)/i }));
    expect(screen.getByText('Whisper Large v3')).toBeInTheDocument();
    expect(screen.queryByText('Gemini 2.5 Flash')).not.toBeInTheDocument();

    fireEvent.click(within(modelsPanel).getByRole('button', { name: /^Visi \(1\)/i }));
    expect(screen.getByText('Gemini 2.5 Flash')).toBeInTheDocument();
    expect(screen.queryByText('Whisper Large v3')).not.toBeInTheDocument();

    fireEvent.click(within(modelsPanel).getByRole('button', { name: /^Semua \(2\)/i }));
    expect(screen.getByText('Whisper Large v3')).toBeInTheDocument();

    // Interactive Suara toggle directly on existing model row
    const geminiRow = screen.getByTestId('shared-model-row-model-1');
    const suaraBtn = within(geminiRow).getByRole('button', { name: /^Suara$/i });
    expect(suaraBtn).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(suaraBtn);
    await waitFor(() => {
      expect(adminApi.updateSharedModel).toHaveBeenCalledWith('model-1', { supports_audio: true });
    });

    // Auto-guess capability when typing whisper-large-v3 in manual form
    const codeInput = screen.getByLabelText(/Kode Model/i);
    const manualForm = codeInput.closest('form')!;
    fireEvent.change(codeInput, { target: { value: 'whisper-large-v3' } });

    expect(within(manualForm).getByRole('button', { name: /^Teks$/i })).toHaveAttribute('aria-pressed', 'false');
    expect(within(manualForm).getByRole('button', { name: /^Visi$/i })).toHaveAttribute('aria-pressed', 'false');
    expect(within(manualForm).getByRole('button', { name: /^Suara$/i })).toHaveAttribute('aria-pressed', 'true');

    // Manual override stops subsequent auto-inference until submit
    fireEvent.click(within(manualForm).getByRole('button', { name: /^Visi$/i }));
    expect(within(manualForm).getByRole('button', { name: /^Visi$/i })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.change(codeInput, { target: { value: 'llama-3.3-70b-versatile' } });
    expect(within(manualForm).getByRole('button', { name: /^Visi$/i })).toHaveAttribute('aria-pressed', 'true');

    // Priority > 10000 validation in manual add model form
    fireEvent.change(screen.getByLabelText(/Nama Tampilan Model/i), { target: { value: 'Llama 3.3' } });
    fireEvent.change(screen.getByLabelText(/^Prioritas$/i), { target: { value: '10001' } });
    fireEvent.click(screen.getByRole('button', { name: /Tambah Model/i }));
    expect(await screen.findByText(/antara 1 dan 10\.000/i)).toBeInTheDocument();
    expect(adminApi.addSharedModel).not.toHaveBeenCalled();
  });

  it('honestly distinguishes Pilih Semua Gratis vs Pilih Semua Tersedia and excludes paid models when free exist', async () => {
    vi.mocked(adminApi.discoverProviderModels).mockResolvedValue({
      provider_id: 'prov-1',
      protocol: 'OPENAI',
      pricing_available: true,
      models: [
        {
          model_name: 'free-model-1',
          display_name: 'Free Model 1',
          is_free: true,
          free_tier_label: 'Gratis',
          supports_text: true,
          supports_vision: false,
          supports_audio: false,
          already_registered: false,
          context_length: 8192,
        },
        {
          model_name: 'paid-model-1',
          display_name: 'Paid Model 1',
          is_free: false,
          free_tier_label: 'Berbayar',
          supports_text: true,
          supports_vision: true,
          supports_audio: false,
          already_registered: false,
          context_length: 128000,
        },
      ],
    });

    renderAdminPage();
    await screen.findByText('Gemini Utama');
    fireEvent.click(screen.getByRole('button', { name: /Lacak Model/i }));

    const dialog = await screen.findByRole('dialog');
    await waitFor(() => {
      expect(within(dialog).getByText('Free Model 1')).toBeInTheDocument();
    });

    // Switch to Semua where both free and paid are visible
    fireEvent.click(within(dialog).getByRole('button', { name: /^Semua \(2\)$/i }));
    const selectFreeBtn = within(dialog).getByRole('button', { name: /^Pilih Semua Gratis$/i });
    fireEvent.click(selectFreeBtn);

    expect(within(dialog).getByRole('checkbox', { name: /Pilih model Free Model 1/i })).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: /Pilih model Paid Model 1/i })).not.toBeChecked();

    // Now switch to Visi where only paid model is visible (no free rows visible)
    fireEvent.click(within(dialog).getByRole('button', { name: /^Visi \(1\)$/i }));
    const selectAvailableBtn = within(dialog).getByRole('button', { name: /^Pilih Semua Tersedia$/i });
    expect(within(dialog).queryByRole('button', { name: /^Pilih Semua Gratis$/i })).not.toBeInTheDocument();

    fireEvent.click(selectAvailableBtn);
    expect(within(dialog).getByRole('checkbox', { name: /Pilih model Paid Model 1/i })).toBeChecked();
  });

  it('chunks batch import of >50 models into sequential batches of 50 without error', async () => {
    const manyModels = Array.from({ length: 55 }, (_, idx) => ({
      model_name: `model-${idx + 1}`,
      display_name: `Model ${idx + 1}`,
      is_free: null as null,
      free_tier_label: 'Standar / Tidak tersedia',
      supports_text: true,
      supports_vision: false,
      supports_audio: false,
      already_registered: false,
      context_length: 8192,
    }));

    vi.mocked(adminApi.discoverProviderModels).mockResolvedValue({
      provider_id: 'prov-1',
      protocol: 'OPENAI',
      pricing_available: false,
      models: manyModels,
    });
    vi.mocked(adminApi.batchAddSharedModels).mockResolvedValue({
      created: [],
      skipped_existing: [],
    });

    renderAdminPage();
    await screen.findByText('Gemini Utama');
    fireEvent.click(screen.getByRole('button', { name: /Lacak Model/i }));

    const dialog = await screen.findByRole('dialog');
    await waitFor(() => {
      expect(within(dialog).getByText('Model 1')).toBeInTheDocument();
    });

    fireEvent.click(within(dialog).getByRole('button', { name: /^Pilih Semua Tersedia$/i }));
    fireEvent.click(within(dialog).getByRole('button', { name: /Tambahkan Model Terpilih \(55\)/i }));

    await waitFor(() => {
      expect(adminApi.batchAddSharedModels).toHaveBeenCalledTimes(2);
      expect(vi.mocked(adminApi.batchAddSharedModels).mock.calls[0][1]).toHaveLength(50);
      expect(vi.mocked(adminApi.batchAddSharedModels).mock.calls[1][1]).toHaveLength(5);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('ignores stale in-flight discoverProviderModels responses when modal closes and reopens', async () => {
    let resolveFirst!: (val: Awaited<ReturnType<typeof adminApi.discoverProviderModels>>) => void;
    let resolveSecond!: (val: Awaited<ReturnType<typeof adminApi.discoverProviderModels>>) => void;

    vi.mocked(adminApi.discoverProviderModels)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          })
      );

    renderAdminPage();
    await screen.findByText('Gemini Utama');
    fireEvent.click(screen.getByRole('button', { name: /Lacak Model/i }));

    const firstDialog = await screen.findByRole('dialog');
    // Close modal while first request is still in-flight
    fireEvent.click(within(firstDialog).getByRole('button', { name: /^Tutup$/i }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    // Reopen modal -> triggers second request
    fireEvent.click(screen.getByRole('button', { name: /Lacak Model/i }));
    const secondDialog = await screen.findByRole('dialog');

    // Second request finishes first with fresh data
    resolveSecond({
      provider_id: 'prov-1',
      protocol: 'OPENAI',
      pricing_available: false,
      models: [
        {
          model_name: 'fresh-model',
          display_name: 'Fresh Model',
          is_free: null,
          free_tier_label: 'Standar / Tidak tersedia',
          supports_text: true,
          supports_vision: false,
          supports_audio: false,
          already_registered: false,
          context_length: 8192,
        },
      ],
    });
    expect(await within(secondDialog).findByText('Fresh Model')).toBeInTheDocument();

    // First stale request finally resolves later -> must be ignored
    resolveFirst({
      provider_id: 'prov-1',
      protocol: 'OPENAI',
      pricing_available: false,
      models: [
        {
          model_name: 'stale-model',
          display_name: 'Stale Model',
          is_free: null,
          free_tier_label: 'Standar / Tidak tersedia',
          supports_text: true,
          supports_vision: false,
          supports_audio: false,
          already_registered: false,
          context_length: 8192,
        },
      ],
    });

    await waitFor(() => {
      expect(within(secondDialog).getByText('Fresh Model')).toBeInTheDocument();
      expect(within(secondDialog).queryByText('Stale Model')).not.toBeInTheDocument();
    });
  });
});
