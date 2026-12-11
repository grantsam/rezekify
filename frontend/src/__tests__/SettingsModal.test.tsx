import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SettingsModal } from '../components/SettingsModal';
import * as apiClient from '../services/apiClient';

describe('SettingsModal Component', () => {
  const mockSettings = {
    telegram: {
      is_connected: false,
      telegram_chat_id: null,
      bot_username: 'RezekifyBot',
    },
    ai: {
      is_custom_ai_enabled: false,
      provider: 'SYSTEM' as const,
      protocol: null,
      base_url: null,
      model: 'gemini-2.5-flash',
      has_api_key: false,
      key_hint: null,
    },
    profile: {
      id: 'usr-1',
      email: 'user@rezekify.local',
      full_name: 'Pengguna Rezekify',
      monthly_cycle_day: 1,
      safe_runway_threshold: 30000,
    },
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(apiClient, 'getSettings').mockResolvedValue(mockSettings);
  });

  it('renders nothing when isOpen is false', () => {
    const { container } = render(
      <SettingsModal isOpen={false} onClose={vi.fn()} />
    );
    expect(container.firstChild).toBeNull();
  });

  it('renders modal header and tab triggers when open', async () => {
    render(<SettingsModal isOpen={true} onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('Pengaturan Akun & Sistem')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Integrasi Telegram/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Asisten AI & Kunci Pribadi/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /^Tutup$/i })).toBeInTheDocument();
    });
  });

  it('generates telegram pairing code and displays 1-click deep link', async () => {
    vi.spyOn(apiClient, 'getTelegramPairingCode').mockResolvedValue({
      pairing_code: 'DK-7788',
    });

    render(<SettingsModal isOpen={true} onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Dapatkan Kode Pairing/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Dapatkan Kode Pairing/i }));

    await waitFor(() => {
      expect(screen.getByText('DK-7788')).toBeInTheDocument();
      const deepLink = screen.getByRole('link', { name: /Buka Telegram/i });
      expect(deepLink).toHaveAttribute('href', 'https://t.me/RezekifyBot?start=DK-7788');
      expect(deepLink).toHaveAttribute('target', '_blank');
    });
  });

  it('unlinks telegram when connected after inline confirmation', async () => {
    vi.spyOn(apiClient, 'getSettings').mockResolvedValue({
      ...mockSettings,
      telegram: { is_connected: true, telegram_chat_id: 12345, bot_username: 'RezekifyBot' },
    });
    const unlinkSpy = vi.spyOn(apiClient, 'unlinkTelegram').mockResolvedValue({
      success: true,
      message: 'Unlinked',
    });

    render(<SettingsModal isOpen={true} onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText(/Terhubung: ID 12345/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Putuskan Hubungan/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Putuskan Hubungan/i }));
    expect(
      screen.getByText('Putuskan tautan Telegram? Pencatatan via bot akan berhenti sampai ditautkan ulang.')
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Batal' }));
    expect(unlinkSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Putuskan Hubungan/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Putuskan Telegram' }));

    await waitFor(() => {
      expect(unlinkSpy).toHaveBeenCalledTimes(1);
    });
  });

  it('shows error feedback when copying pairing code to clipboard fails', async () => {
    vi.spyOn(apiClient, 'getTelegramPairingCode').mockResolvedValue({
      pairing_code: 'DK-9911',
    });
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('Clipboard blocked')) },
      writable: true,
      configurable: true,
    });

    render(<SettingsModal isOpen={true} onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Dapatkan Kode Pairing/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Dapatkan Kode Pairing/i }));

    await waitFor(() => {
      expect(screen.getByText('DK-9911')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Salin kode pairing/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Gagal menyalin otomatis. Salin kode secara manual.'
      );
    });
  });

  it('switches to AI BYOK tab, validates key and saves settings', async () => {
    const validateSpy = vi.spyOn(apiClient, 'validateAIKey').mockResolvedValue({
      valid: true,
      message: 'Koneksi ke endpoint OPENAI berhasil diverifikasi.',
    });
    const updateSpy = vi.spyOn(apiClient, 'updateAISettings').mockResolvedValue({
      is_custom_ai_enabled: true,
      provider: 'CUSTOM',
      protocol: 'OPENAI',
      base_url: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      has_api_key: true,
      key_hint: '...9999',
    });

    render(<SettingsModal isOpen={true} onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Asisten AI & Kunci Pribadi/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Asisten AI & Kunci Pribadi/i }));

    // Toggle Kunci API Pribadi
    const byokCard = screen.getByRole('button', { name: /Kunci API Pribadi/i });
    fireEvent.click(byokCard);

    expect(
      screen.getByText(/Kunci API Anda disimpan terenkripsi/i)
    ).toBeInTheDocument();

    // Fill Base URL, Model, and API key
    const baseUrlInput = screen.getByLabelText(/Alamat URL Dasar/i);
    fireEvent.change(baseUrlInput, { target: { value: 'https://api.openai.com/v1' } });

    const modelInput = screen.getByLabelText(/Nama Model/i);
    fireEvent.change(modelInput, { target: { value: 'gpt-4o-mini' } });

    const keyInput = screen.getByLabelText(/Kunci API/i);
    fireEvent.change(keyInput, { target: { value: 'sk-TestKey9999' } });

    // Test connection
    const testBtn = screen.getByRole('button', { name: /Uji Koneksi/i });
    fireEvent.click(testBtn);

    await waitFor(() => {
      expect(validateSpy).toHaveBeenCalledWith({
        protocol: 'OPENAI',
        base_url: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        api_key: 'sk-TestKey9999',
      });
      expect(screen.getByText(/Koneksi ke endpoint OPENAI berhasil diverifikasi/i)).toBeInTheDocument();
    });

    // Save settings
    const saveBtn = screen.getByRole('button', { name: /Simpan Pengaturan/i });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          is_custom_ai_enabled: true,
          active_profile_id: expect.any(String),
          model: 'gpt-4o-mini',
          profiles: [
            expect.objectContaining({
              protocol: 'OPENAI',
              base_url: 'https://api.openai.com/v1',
              models: ['gpt-4o-mini'],
              active_key_id: expect.any(String),
              keys: [
                expect.objectContaining({
                  api_key: 'sk-TestKey9999',
                  is_active: true,
                }),
              ],
            }),
          ],
        })
      );
    });
  });

  it('renders profile tab trigger and displays pre-populated cycle and threshold values with clarified copy', async () => {
    render(<SettingsModal isOpen={true} onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Siklus & Batas Waspada/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Siklus & Batas Waspada/i }));

    const cycleDayInput = screen.getByLabelText(/Tanggal Awal Siklus \/ Gajian Bulanan/i) as HTMLInputElement;
    const thresholdInput = screen.getByLabelText(/Batas Minimum Waspada \(Harian\)/i) as HTMLInputElement;

    expect(cycleDayInput.value).toBe('1');
    expect(thresholdInput.value).toBe('30000');
    expect(screen.getByText(/Nominal gaji dicatat melalui transaksi Pemasukan/i)).toBeInTheDocument();
    expect(screen.getByText(/Batas Aman Harian dihitung otomatis dari Saldo Bebas Pakai/i)).toBeInTheDocument();

    // Verify 2-digit cycle day typing (clearing first and typing "15" works cleanly)
    fireEvent.change(cycleDayInput, { target: { value: '' } });
    expect(cycleDayInput.value).toBe('');
    fireEvent.change(cycleDayInput, { target: { value: '15' } });
    expect(cycleDayInput.value).toBe('15');
    expect(screen.getByText('Tiap tanggal 15 per bulan')).toBeInTheDocument();
  });

  it('updates monthly cycle day and safe runway threshold and calls updateUserProfile on submit', async () => {
    const updateProfileSpy = vi.spyOn(apiClient, 'updateUserProfile').mockResolvedValue({
      id: 'usr-1',
      email: 'user@rezekify.local',
      full_name: 'Pengguna Rezekify',
      monthly_cycle_day: 25,
      safe_runway_threshold: 50000,
    });
    const onUpdated = vi.fn();

    render(<SettingsModal isOpen={true} onClose={vi.fn()} onSettingsUpdated={onUpdated} />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Siklus & Batas Waspada/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Siklus & Batas Waspada/i }));

    const cycleDayInput = screen.getByLabelText(/Tanggal Awal Siklus \/ Gajian Bulanan/i);
    const thresholdInput = screen.getByLabelText(/Batas Minimum Waspada \(Harian\)/i);

    fireEvent.change(cycleDayInput, { target: { value: '25' } });
    fireEvent.change(thresholdInput, { target: { value: '50000' } });

    const saveBtn = screen.getByRole('button', { name: /Simpan Preferensi Siklus/i });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(updateProfileSpy).toHaveBeenCalledWith({
        monthly_cycle_day: 25,
        safe_runway_threshold: 50000,
      });
      expect(
        screen.getByText(/Preferensi siklus dan Batas Minimum Waspada berhasil disimpan/i)
      ).toBeInTheDocument();
      expect(onUpdated).toHaveBeenCalled();
    });
  });

  it('validates cycle day and threshold inputs before submitting', async () => {
    const updateProfileSpy = vi.spyOn(apiClient, 'updateUserProfile');

    render(<SettingsModal isOpen={true} onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Siklus & Batas Waspada/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Siklus & Batas Waspada/i }));

    const cycleDayInput = screen.getByLabelText(/Tanggal Awal Siklus \/ Gajian Bulanan/i);
    const saveBtn = screen.getByRole('button', { name: /Simpan Preferensi Siklus/i });

    // Invalid day (> 31)
    fireEvent.change(cycleDayInput, { target: { value: '35' } });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(
        screen.getByText(/Tanggal siklus bulanan harus berupa bilangan bulat antara 1 dan 31/i)
      ).toBeInTheDocument();
      expect(updateProfileSpy).not.toHaveBeenCalled();
    });
  });

  it('allows switching protocol and entering custom endpoint details in BYOK tab', async () => {
    const updateSpy = vi.spyOn(apiClient, 'updateAISettings').mockResolvedValue({
      is_custom_ai_enabled: true,
      provider: 'CUSTOM',
      protocol: 'ANTHROPIC',
      base_url: 'https://api.anthropic.com',
      model: 'claude-3-5-haiku-20241022',
      has_api_key: true,
      key_hint: '...9999',
    });

    render(<SettingsModal isOpen={true} onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Asisten AI & Kunci Pribadi/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Asisten AI & Kunci Pribadi/i }));

    const byokCard = screen.getByRole('button', { name: /Kunci API Pribadi/i });
    fireEvent.click(byokCard);

    // Switch protocol to Anthropic
    const anthropicRadio = screen.getByRole('radio', { name: /Kompatibel Anthropic/i });
    fireEvent.click(anthropicRadio);

    // Fill base URL, model, and key
    const baseUrlInput = screen.getByLabelText(/Alamat URL Dasar/i);
    fireEvent.change(baseUrlInput, { target: { value: 'https://api.anthropic.com' } });

    const modelInput = screen.getByLabelText(/Nama Model/i);
    fireEvent.change(modelInput, { target: { value: 'claude-3-5-haiku-20241022' } });

    const keyInput = screen.getByLabelText(/Kunci API/i);
    fireEvent.change(keyInput, { target: { value: 'sk-ant-test-9999' } });

    const saveBtn = screen.getByRole('button', { name: /Simpan Pengaturan/i });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          is_custom_ai_enabled: true,
          active_profile_id: expect.any(String),
          model: 'claude-3-5-haiku-20241022',
          profiles: [
            expect.objectContaining({
              protocol: 'ANTHROPIC',
              base_url: 'https://api.anthropic.com',
              models: ['claude-3-5-haiku-20241022'],
              keys: [
                expect.objectContaining({
                  api_key: 'sk-ant-test-9999',
                  is_active: true,
                }),
              ],
            }),
          ],
        })
      );
    });
  });

  it('supports adding multiple BYOK profiles, multiple models, multiple API keys, and manual active key selection', async () => {
    const updateSpy = vi.spyOn(apiClient, 'updateAISettings').mockResolvedValue({
      is_custom_ai_enabled: true,
      provider: 'CUSTOM',
      protocol: 'ANTHROPIC',
      base_url: 'https://api.anthropic.com',
      model: 'claude-3-5-sonnet-latest',
      has_api_key: true,
      key_hint: '...3333',
      active_profile_id: 'prof-anthropic',
      profiles: [],
      available_models: [],
    });

    render(<SettingsModal isOpen={true} onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Asisten AI & Kunci Pribadi/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Asisten AI & Kunci Pribadi/i }));
    fireEvent.click(screen.getByRole('button', { name: /Kunci API Pribadi/i }));

    // Configure Profile 1
    fireEvent.change(screen.getByLabelText(/Nama Profil/i), { target: { value: 'OpenAI Personal' } });
    fireEvent.change(screen.getByLabelText(/Alamat URL Dasar/i), {
      target: { value: 'https://api.openai.com/v1' },
    });

    // Add multiple models to Profile 1
    const modelInput = screen.getByLabelText(/Nama Model/i);
    fireEvent.change(modelInput, { target: { value: 'gpt-4o-mini' } });
    fireEvent.click(screen.getByRole('button', { name: /Tambah Model/i }));

    fireEvent.change(modelInput, { target: { value: 'gpt-4o' } });
    fireEvent.click(screen.getByRole('button', { name: /Tambah Model/i }));

    expect(screen.getByText('gpt-4o-mini')).toBeInTheDocument();
    expect(screen.getByText('gpt-4o')).toBeInTheDocument();

    // Add multiple keys to Profile 1 and manually activate Backup
    const keyLabelInput = screen.getByLabelText(/Label Kunci/i);
    const apiKeyInput = screen.getByLabelText(/Kunci API/i);

    fireEvent.change(keyLabelInput, { target: { value: 'Primary' } });
    fireEvent.change(apiKeyInput, { target: { value: 'sk-openai-primary-1111' } });
    fireEvent.click(screen.getByRole('button', { name: /Tambah Kunci/i }));

    fireEvent.change(keyLabelInput, { target: { value: 'Backup' } });
    fireEvent.change(apiKeyInput, { target: { value: 'sk-openai-backup-2222' } });
    fireEvent.click(screen.getByRole('button', { name: /Tambah Kunci/i }));

    const activateBackupBtn = screen.getByRole('button', { name: /Aktifkan Kunci.*Backup/i });
    fireEvent.click(activateBackupBtn);

    // Add Profile 2
    fireEvent.click(screen.getByRole('button', { name: /Tambah Profil/i }));
    fireEvent.change(screen.getByLabelText(/Nama Profil/i), { target: { value: 'Anthropic Work' } });
    fireEvent.click(screen.getByRole('radio', { name: /Kompatibel Anthropic/i }));
    fireEvent.change(screen.getByLabelText(/Alamat URL Dasar/i), {
      target: { value: 'https://api.anthropic.com' },
    });
    fireEvent.change(screen.getByLabelText(/Nama Model/i), {
      target: { value: 'claude-3-5-sonnet-latest' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Tambah Model/i }));
    fireEvent.change(screen.getByLabelText(/Label Kunci/i), { target: { value: 'Claude Key' } });
    fireEvent.change(screen.getByLabelText(/Kunci API/i), { target: { value: 'sk-ant-work-3333' } });
    fireEvent.click(screen.getByRole('button', { name: /Tambah Kunci/i }));

    fireEvent.click(screen.getByRole('button', { name: /Simpan Pengaturan/i }));

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledTimes(1);
      const payload = updateSpy.mock.calls[0][0];
      expect(payload.is_custom_ai_enabled).toBe(true);
      expect(payload.model).toBe('claude-3-5-sonnet-latest');
      expect(payload.profiles).toHaveLength(2);
      expect(payload.profiles?.[0]).toMatchObject({
        name: 'OpenAI Personal',
        protocol: 'OPENAI',
        base_url: 'https://api.openai.com/v1',
        models: ['gpt-4o-mini', 'gpt-4o'],
      });
      expect(payload.profiles?.[0].keys).toEqual([
        expect.objectContaining({ label: 'Primary', api_key: 'sk-openai-primary-1111', is_active: false }),
        expect.objectContaining({ label: 'Backup', api_key: 'sk-openai-backup-2222', is_active: true }),
      ]);
      expect(payload.profiles?.[1]).toMatchObject({
        name: 'Anthropic Work',
        protocol: 'ANTHROPIC',
        base_url: 'https://api.anthropic.com',
        models: ['claude-3-5-sonnet-latest'],
      });
      expect(payload.active_profile_id).toBe(payload.profiles?.[1].id);
    });
  });

  it('validates a saved key via profile_id and key_id without retyping raw api_key', async () => {
    vi.spyOn(apiClient, 'getSettings').mockResolvedValue({
      ...mockSettings,
      ai: {
        is_custom_ai_enabled: true,
        provider: 'CUSTOM',
        protocol: 'OPENAI',
        base_url: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        has_api_key: true,
        key_hint: '...1111',
        active_profile_id: 'prof-openai',
        profiles: [
          {
            id: 'prof-openai',
            name: 'OpenAI Personal',
            protocol: 'OPENAI',
            base_url: 'https://api.openai.com/v1',
            models: ['gpt-4o-mini', 'gpt-4o'],
            active_key_id: 'key-1',
            keys: [
              { id: 'key-1', label: 'Primary', key_hint: '...1111', is_active: true },
              { id: 'key-2', label: 'Backup', key_hint: '...2222', is_active: false },
            ],
          },
        ],
        available_models: [],
      },
    });
    const validateSpy = vi.spyOn(apiClient, 'validateAIKey').mockResolvedValue({
      valid: true,
      message: 'Koneksi ke endpoint OPENAI berhasil diverifikasi.',
    });

    render(<SettingsModal isOpen={true} onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Asisten AI & Kunci Pribadi/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Asisten AI & Kunci Pribadi/i }));

    await waitFor(() => {
      expect(screen.getByText('Primary')).toBeInTheDocument();
      expect(screen.getByText('Backup')).toBeInTheDocument();
    });

    // Test saved Backup key directly
    fireEvent.click(screen.getByRole('button', { name: /^Uji Backup$/i }));

    await waitFor(() => {
      expect(validateSpy).toHaveBeenCalledWith({
        protocol: 'OPENAI',
        base_url: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        profile_id: 'prof-openai',
        key_id: 'key-2',
      });
    });

    // Also test Uji Koneksi using currently active saved key (key-1)
    fireEvent.click(screen.getByRole('button', { name: /Uji Koneksi/i }));

    await waitFor(() => {
      expect(validateSpy).toHaveBeenLastCalledWith({
        protocol: 'OPENAI',
        base_url: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        profile_id: 'prof-openai',
        key_id: 'key-1',
      });
    });
  });

  it('renders sliding pill inside active tab and moves it across Telegram, BYOK, and Siklus tabs', async () => {
    render(<SettingsModal isOpen={true} onClose={vi.fn()} />);

    const telegramBtn = await screen.findByRole('button', { name: /Integrasi Telegram/i });
    const aiBtn = screen.getByRole('button', { name: /Asisten AI & Kunci Pribadi/i });
    const profileBtn = screen.getByRole('button', { name: /Siklus & Batas Waspada/i });

    expect(telegramBtn.querySelector('[data-testid="settings-tab-pill"]')).not.toBeNull();
    expect(telegramBtn).toHaveClass('text-white');
    expect(aiBtn.querySelector('[data-testid="settings-tab-pill"]')).toBeNull();
    expect(profileBtn.querySelector('[data-testid="settings-tab-pill"]')).toBeNull();

    fireEvent.click(aiBtn);
    await waitFor(() => {
      expect(aiBtn.querySelector('[data-testid="settings-tab-pill"]')).not.toBeNull();
      expect(aiBtn).toHaveClass('text-white');
      expect(telegramBtn.querySelector('[data-testid="settings-tab-pill"]')).toBeNull();
      expect(screen.getByRole('button', { name: /Kunci API Pribadi/i })).toBeInTheDocument();
    });

    fireEvent.click(profileBtn);
    await waitFor(() => {
      expect(profileBtn.querySelector('[data-testid="settings-tab-pill"]')).not.toBeNull();
      expect(profileBtn).toHaveClass('text-white');
      expect(aiBtn.querySelector('[data-testid="settings-tab-pill"]')).toBeNull();
      expect(screen.getByLabelText(/Tanggal Awal Siklus \/ Gajian Bulanan/i)).toBeInTheDocument();
    });
  });

  it('updates DOM cleanly with two-step confirmations when adding and removing profiles, models, and API keys', async () => {
    render(<SettingsModal isOpen={true} onClose={vi.fn()} />);

    const aiBtn = await screen.findByRole('button', { name: /Asisten AI & Kunci Pribadi/i });
    fireEvent.click(aiBtn);
    fireEvent.click(screen.getByRole('button', { name: /Kunci API Pribadi/i }));

    // Add and remove model chip
    const modelInput = screen.getByLabelText(/Nama Model/i);
    fireEvent.change(modelInput, { target: { value: 'gpt-4o-mini' } });
    fireEvent.click(screen.getByRole('button', { name: /Tambah Model/i }));
    expect(screen.getByText('gpt-4o-mini')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Hapus model gpt-4o-mini/i }));
    await waitFor(() => {
      expect(screen.queryByText('gpt-4o-mini')).not.toBeInTheDocument();
    });

    // Add and remove API key item (requires two-step inline confirmation)
    fireEvent.change(screen.getByLabelText(/Label Kunci/i), { target: { value: 'TempKey' } });
    fireEvent.change(screen.getByLabelText(/Kunci API/i), { target: { value: 'sk-temp-1234' } });
    fireEvent.click(screen.getByRole('button', { name: /Tambah Kunci/i }));
    expect(screen.getByText('TempKey')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Hapus TempKey/i }));
    expect(screen.getByText(/Hapus kunci "TempKey"\?/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Ya, Hapus Kunci/i }));
    await waitFor(() => {
      expect(screen.queryByText('TempKey')).not.toBeInTheDocument();
    });

    // Add and delete AI profile (requires two-step inline confirmation)
    fireEvent.click(screen.getByRole('button', { name: /Tambah Profil/i }));
    expect(screen.getByRole('button', { name: /Profil AI 2/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Hapus Profil/i }));
    expect(screen.getByText(/Hapus profil "Profil AI 2"\?/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Ya, Hapus Profil/i }));
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /Profil AI 2/i })).not.toBeInTheDocument();
    });
  });

  it('displays Shared Platform daily quota status in AI tab when using platform default', async () => {
    vi.spyOn(apiClient, 'getSettings').mockResolvedValue({
      ...mockSettings,
      ai: {
        ...mockSettings.ai,
        model: 'auto',
        shared_quota: {
          daily_limit: 30,
          used_today: 5,
          bonus_today: 0,
          remaining_today: 25,
          is_paused: false,
          is_global_cap_reached: false,
        },
      },
    });

    render(<SettingsModal isOpen={true} onClose={vi.fn()} />);

    const aiBtn = await screen.findByRole('button', { name: /Asisten AI & Kunci Pribadi/i });
    fireEvent.click(aiBtn);

    expect(await screen.findByTestId('settings-shared-quota-card')).toHaveTextContent(
      'Kuota Harian: 25/30 tersisa'
    );
  });

  it('keeps loading indicator out of the header top-right so the close button stays clear while settings load', async () => {
    // Settings request never resolves: modal stays in its loading state.
    vi.spyOn(apiClient, 'getSettings').mockReturnValue(new Promise(() => {}));
    const onClose = vi.fn();

    render(<SettingsModal isOpen={true} onClose={onClose} />);

    const title = await screen.findByText('Pengaturan Akun & Sistem');
    const header = title.closest('header');
    expect(header).not.toBeNull();
    // No spinner beside/overlapping the X in the header's top-right corner.
    expect(header?.querySelector('.animate-spin')).toBeNull();

    // Loading feedback still exists, as a thin bar below the header.
    const loadingBar = screen.getByTestId('settings-loading-bar');
    expect(loadingBar).toBeInTheDocument();
    expect(header?.contains(loadingBar)).toBe(false);

    // Close button remains present, enabled, and clickable during loading.
    const closeButton = screen.getByRole('button', { name: /^close$/i });
    expect(closeButton).not.toBeDisabled();
    fireEvent.click(closeButton);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
