import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AIChatView } from '../components/AIChatView';
import { ToastProvider } from '../context/ToastContext';
import * as apiClient from '../services/apiClient';

vi.mock('../services/apiClient', async () => {
  const actual = await vi.importActual('../services/apiClient');
  return {
    ...actual,
    getChatMessages: vi.fn(),
    clearChatMessages: vi.fn(),
    submitChatMessage: vi.fn(),
    submitChatReceipt: vi.fn(),
    submitChatVoice: vi.fn(),
    deleteTransaction: vi.fn(),
    getSettings: vi.fn(),
    switchActiveAIModel: vi.fn(),
  };
});

const AUTO_MODEL_OPTION = {
  source: 'SYSTEM' as const,
  profile_id: null,
  shared_model_id: null,
  profile_name: 'Model Bawaan Platform',
  model: 'auto',
  label: 'Model Bawaan Platform: Auto (Rotasi Otomatis)',
  capabilities: ['text', 'vision', 'audio'],
};

const MUSE_MODEL_OPTION = {
  source: 'SYSTEM' as const,
  profile_id: null,
  shared_model_id: null,
  profile_name: 'Muse',
  model: 'muse',
  label: 'Muse (Agen Pameran)',
  capabilities: ['text', 'vision', 'audio'],
};

function settingsWithActiveModel(model: string) {
  return {
    telegram: { is_connected: false, telegram_chat_id: null, bot_username: 'RezekifyBot' },
    ai: {
      is_custom_ai_enabled: false,
      provider: 'SYSTEM' as const,
      protocol: null,
      base_url: null,
      model,
      has_api_key: false,
      key_hint: null,
      active_profile_id: null,
      active_shared_model_id: null,
      profiles: [],
      available_models: [AUTO_MODEL_OPTION, MUSE_MODEL_OPTION],
    },
  };
}

describe('AIChatView Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('loads and renders chat message history on mount', async () => {
    vi.mocked(apiClient.getChatMessages).mockResolvedValue([
      { id: '1', role: 'user', content: 'makan siang 35rb', created_at: new Date().toISOString() },
      { id: '2', role: 'assistant', content: '✅ Tercatat: Rp 35,000', created_at: new Date().toISOString() },
    ]);

    render(<AIChatView onNavigateToLedger={vi.fn()} onDataMutated={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('makan siang 35rb')).toBeInTheDocument();
      expect(screen.getByText('✅ Tercatat: Rp 35,000')).toBeInTheDocument();
    });
  });

  it('submits a new message, updates feed and telemetry', async () => {
    vi.mocked(apiClient.getChatMessages).mockResolvedValue([]);
    vi.mocked(apiClient.submitChatMessage).mockResolvedValue({
      reply: '✅ Berhasil dicatat: Kopi 20rb',
      message_id: 'new-msg-1',
      transaction: {
        id: 'tx-999',
        amount: 20000,
        account_name: 'BCA',
        category_name: 'Minuman',
        description: 'Kopi',
        type: 'EXPENSE',
        account_balance_after: 80000,
      },
      telemetry: {
        operational_free_cash: 500000,
        daily_safe_runway: 50000,
        days_remaining: 10,
        health_status: 'HEALTHY',
      },
    });

    const onDataMutated = vi.fn();
    render(<AIChatView onNavigateToLedger={vi.fn()} onDataMutated={onDataMutated} />);

    const textarea = screen.getByPlaceholderText(/tanya atau catat keuangan/i);
    fireEvent.change(textarea, { target: { value: 'kopi 20rb bca' } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });

    await waitFor(() => {
      expect(apiClient.submitChatMessage).toHaveBeenCalledWith('kopi 20rb bca');
      expect(screen.getByText('✅ Berhasil dicatat: Kopi 20rb')).toBeInTheDocument();
      expect(onDataMutated).toHaveBeenCalled();
    });
  });

  it('handles clearing chat history with inline confirmation and cancellation', async () => {
    vi.mocked(apiClient.getChatMessages).mockResolvedValue([
      { id: '1', role: 'user', content: 'pesan lama', created_at: new Date().toISOString() },
    ]);
    vi.mocked(apiClient.clearChatMessages).mockResolvedValue({ status: 'cleared' });

    render(<AIChatView onNavigateToLedger={vi.fn()} onDataMutated={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByText('pesan lama')).toBeInTheDocument();
    });

    const resetBtn = screen.getByRole('button', { name: /bersihkan riwayat/i });
    fireEvent.click(resetBtn);

    expect(screen.getByText(/Hapus seluruh riwayat percakapan\?/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Batal' }));
    expect(screen.queryByText(/Hapus seluruh riwayat percakapan\?/i)).not.toBeInTheDocument();
    expect(apiClient.clearChatMessages).not.toHaveBeenCalled();

    fireEvent.click(resetBtn);
    fireEvent.click(screen.getByRole('button', { name: 'Hapus Riwayat' }));

    await waitFor(() => {
      expect(apiClient.clearChatMessages).toHaveBeenCalledTimes(1);
      expect(screen.queryByText('pesan lama')).not.toBeInTheDocument();
    });
  });

  it('surfaces visible error alert when clearing chat history fails', async () => {
    vi.mocked(apiClient.getChatMessages).mockResolvedValue([
      { id: '1', role: 'user', content: 'pesan lama', created_at: new Date().toISOString() },
    ]);
    vi.mocked(apiClient.clearChatMessages).mockRejectedValue(new Error(''));

    render(<AIChatView onNavigateToLedger={vi.fn()} onDataMutated={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByText('pesan lama')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /bersihkan riwayat/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Hapus Riwayat' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Riwayat percakapan gagal dihapus karena kendala sementara. Periksa koneksi Anda lalu coba lagi.'
      );
    });
  });

  it('submits a receipt image file successfully', async () => {
    vi.mocked(apiClient.getChatMessages).mockResolvedValue([]);
    vi.mocked(apiClient.submitChatReceipt).mockResolvedValue({
      reply: 'Struk bensin Rp 50.000 berhasil diekstrak',
      transaction: {
        id: 'tx-receipt-1',
        amount: 50000,
        account_name: 'Cash',
        category_name: 'Bensin',
        description: 'Pertamax',
        type: 'EXPENSE',
      },
    });

    const onDataMutated = vi.fn();
    render(<AIChatView onNavigateToLedger={vi.fn()} onDataMutated={onDataMutated} />);

    const file = new File(['dummy receipt content'], 'receipt.jpg', { type: 'image/jpeg' });
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [file] } });

    const textarea = screen.getByPlaceholderText(/tanya atau catat keuangan/i);
    fireEvent.change(textarea, { target: { value: 'tolong catat ini' } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });

    await waitFor(() => {
      expect(apiClient.submitChatReceipt).toHaveBeenCalledWith(file, 'tolong catat ini');
      expect(screen.getByText('Struk bensin Rp 50.000 berhasil diekstrak')).toBeInTheDocument();
      expect(onDataMutated).toHaveBeenCalled();
    });
  });

  it('cancels a recorded transaction from card and triggers mutation', async () => {
    vi.mocked(apiClient.getChatMessages).mockResolvedValue([
      {
        id: 'msg-1',
        role: 'assistant',
        content: 'Berhasil dicatat',
        transaction: {
          id: 'tx-to-cancel-1',
          amount: 35000,
          account_name: 'BCA',
          category_name: 'Makan',
          description: 'Nasi Padang',
          type: 'EXPENSE',
        },
        created_at: new Date().toISOString(),
      },
    ]);
    vi.mocked(apiClient.deleteTransaction).mockResolvedValue({ detail: 'deleted' });

    const onDataMutated = vi.fn();
    render(<AIChatView onNavigateToLedger={vi.fn()} onDataMutated={onDataMutated} />);

    await waitFor(() => {
      expect(screen.getByText('Nasi Padang')).toBeInTheDocument();
    });

    const cancelBtn = screen.getByRole('button', { name: /^hapus transaksi$/i });
    fireEvent.click(cancelBtn);

    expect(screen.getByText(/Saldo rekening akan otomatis dikembalikan\./i)).toBeInTheDocument();
    const confirmBtn = screen.getByRole('button', { name: /ya, hapus/i });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(apiClient.deleteTransaction).toHaveBeenCalledWith('tx-to-cancel-1');
      expect(onDataMutated).toHaveBeenCalled();
      expect(screen.getByText('Dihapus')).toBeInTheDocument();
    });
  });

  it('navigates to ledger when clicking View Ledger button', async () => {
    vi.mocked(apiClient.getChatMessages).mockResolvedValue([
      {
        id: 'msg-1',
        role: 'assistant',
        content: 'Tercatat',
        transaction: {
          id: 'tx-view-1',
          amount: 15000,
          account_name: 'BCA',
          category_name: 'Kopi',
          description: 'Kopi Kenangan',
          type: 'EXPENSE',
        },
        created_at: new Date().toISOString(),
      },
    ]);

    const onNavigateToLedger = vi.fn();
    render(<AIChatView onNavigateToLedger={onNavigateToLedger} onDataMutated={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('Kopi Kenangan')).toBeInTheDocument();
    });

    const viewLedgerBtn = screen.getByRole('button', { name: /buka di riwayat transaksi/i });
    fireEvent.click(viewLedgerBtn);

    expect(onNavigateToLedger).toHaveBeenCalledTimes(1);
  });

  it('displays normalized error message when message submission fails', async () => {
    vi.mocked(apiClient.getChatMessages).mockResolvedValue([]);
    vi.mocked(apiClient.submitChatMessage).mockRejectedValue(new Error('Internal Server Error'));

    render(<AIChatView onNavigateToLedger={vi.fn()} onDataMutated={vi.fn()} />);

    const textarea = screen.getByPlaceholderText(/tanya atau catat keuangan/i);
    fireEvent.change(textarea, { target: { value: 'catat gagal' } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });

    await waitFor(() => {
      expect(
        screen.getByText('Layanan sedang mengalami gangguan sementara. Coba beberapa saat lagi.')
      ).toBeInTheDocument();
    });
    expect((textarea as HTMLTextAreaElement).value).toBe('catat gagal');
  });

  it('differentiates loading indicator text for text, receipt, and voice submissions', async () => {
    vi.mocked(apiClient.getChatMessages).mockResolvedValue([]);
    let resolveText!: (val: any) => void;
    vi.mocked(apiClient.submitChatMessage).mockImplementation(
      () => new Promise((res) => { resolveText = res; })
    );
    let resolveReceipt!: (val: any) => void;
    vi.mocked(apiClient.submitChatReceipt).mockImplementation(
      () => new Promise((res) => { resolveReceipt = res; })
    );

    render(<AIChatView onNavigateToLedger={vi.fn()} onDataMutated={vi.fn()} />);

    const textarea = screen.getByPlaceholderText(/tanya atau catat keuangan/i);
    fireEvent.change(textarea, { target: { value: 'cek saldo' } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });

    expect(await screen.findByText('Memproses pesan...')).toBeInTheDocument();
    resolveText({ reply: 'Saldo aman', message_id: 'm1' });
    await waitFor(() => {
      expect(screen.queryByText('Memproses pesan...')).not.toBeInTheDocument();
    });

    const file = new File(['img'], 'struk.jpg', { type: 'image/jpeg' });
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [file] } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });

    expect(await screen.findByText('Membaca struk...')).toBeInTheDocument();
    resolveReceipt({ reply: 'Struk terbaca', message_id: 'm2' });
    await waitFor(() => {
      expect(screen.queryByText('Membaca struk...')).not.toBeInTheDocument();
    });
  });

  it('selects quick prompt chip when chat history is empty', async () => {
    vi.mocked(apiClient.getChatMessages).mockResolvedValue([]);

    render(<AIChatView onNavigateToLedger={vi.fn()} onDataMutated={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('Contoh Pertanyaan Cepat')).toBeInTheDocument();
    });

    const promptBtn = screen.getByText('Berapa Saldo Bebas Pakai saya hari ini?');
    fireEvent.click(promptBtn);

    const textarea = screen.getByPlaceholderText(/tanya atau catat keuangan/i) as HTMLTextAreaElement;
    expect(textarea.value).toBe('Berapa Saldo Bebas Pakai saya hari ini?');
  });

  it('renders back to overview button and triggers onNavigateToOverview', async () => {
    vi.mocked(apiClient.getChatMessages).mockResolvedValue([]);
    const handleNavigate = vi.fn();

    const { container } = render(
      <AIChatView
        onNavigateToLedger={vi.fn()}
        onNavigateToOverview={handleNavigate}
        onDataMutated={vi.fn()}
      />
    );

    const backBtn = screen.getByRole('button', { name: /kembali ke ringkasan/i });
    expect(backBtn).toBeInTheDocument();
    fireEvent.click(backBtn);
    expect(handleNavigate).toHaveBeenCalledTimes(1);

    // Verify glass cockpit container styling and full-width reading/composer columns
    const rootDiv = container.firstChild as HTMLElement;
    // Compact card on mobile (thinner border/shadow), full glass card from sm up.
    expect(rootDiv).toHaveClass('rounded-[20px]', 'sm:rounded-[28px]', 'shadow-none', 'sm:shadow-xl', 'flex-1', 'min-h-0', 'h-full');
    expect(rootDiv).not.toHaveClass('h-[calc(100vh-10rem)]');

    const feedColumn = screen.getByTestId('chat-feed-column');
    expect(feedColumn).toHaveClass('w-full', 'min-h-full', 'flex', 'flex-col');
    expect(feedColumn).not.toHaveClass('max-w-4xl');

    const composerColumn = screen.getByTestId('chat-composer-column');
    expect(composerColumn).toHaveClass('w-full');
    expect(composerColumn).not.toHaveClass('max-w-4xl');
  });

  it('loads available AI models and switches active model in-chat via HeroUI dropdown', async () => {
    const initialModels = [
      {
        source: 'SYSTEM' as const,
        profile_id: null,
        profile_name: 'Shared Platform',
        model: 'gemini-2.5-flash',
        label: 'Shared Platform (Gemini 2.5 Flash)',
      },
      {
        source: 'CUSTOM' as const,
        profile_id: 'prof-1',
        profile_name: 'OpenAI Personal',
        model: 'gpt-4o-mini',
        label: 'OpenAI Personal · gpt-4o-mini',
      },
      {
        source: 'CUSTOM' as const,
        profile_id: 'prof-2',
        profile_name: 'Anthropic',
        model: 'claude-3-7-sonnet-20250219',
        label: 'Anthropic · claude-3-7-sonnet-20250219',
      },
    ];

    vi.mocked(apiClient.getChatMessages).mockResolvedValue([]);
    vi.mocked(apiClient.getSettings).mockResolvedValue({
      telegram: { is_connected: false, telegram_chat_id: null, bot_username: 'RezekifyBot' },
      ai: {
        is_custom_ai_enabled: false,
        provider: 'SYSTEM',
        protocol: null,
        base_url: null,
        model: 'gemini-2.5-flash',
        has_api_key: false,
        key_hint: null,
        active_profile_id: null,
        profiles: [],
        available_models: initialModels,
      },
    });
    vi.mocked(apiClient.switchActiveAIModel).mockResolvedValue({
      is_custom_ai_enabled: true,
      provider: 'CUSTOM',
      protocol: 'OPENAI',
      base_url: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      has_api_key: true,
      key_hint: '...1234',
      active_profile_id: 'prof-1',
      profiles: [],
      available_models: initialModels,
    });

    const onModelChanged = vi.fn();
    render(
      <ToastProvider>
        <AIChatView
          onNavigateToLedger={vi.fn()}
          onDataMutated={vi.fn()}
          onModelChanged={onModelChanged}
        />
      </ToastProvider>
    );

    const selectorBtn = await screen.findByRole('button', { name: /Pilih model AI/i });
    expect(selectorBtn).toHaveTextContent('Model Bawaan Platform (Gemini 2.5 Flash)');
    expect(screen.getByTestId('active-model-badge')).toHaveTextContent(
      'Model Bawaan Platform (Gemini 2.5 Flash)'
    );

    fireEvent.click(selectorBtn);

    const openAiItem = await screen.findByRole('menuitemradio', { name: /OpenAI Personal · gpt-4o-mini/i });
    fireEvent.click(openAiItem);

    await waitFor(() => {
      expect(apiClient.switchActiveAIModel).toHaveBeenCalledWith({
        provider: 'CUSTOM',
        profile_id: 'prof-1',
        shared_model_id: null,
        model: 'gpt-4o-mini',
      });
      expect(onModelChanged).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: /Pilih model AI/i })).toHaveTextContent(
        'OpenAI Personal · gpt-4o-mini'
      );
      expect(screen.getByTestId('active-model-badge')).toHaveTextContent(
        'OpenAI Personal · gpt-4o-mini'
      );
      expect(screen.getByText('Model AI aktif berhasil diubah.')).toBeInTheDocument();
    });
  });

  it('refreshes available models when settingsVersion increments and falls back when getSettings rejects', async () => {
    vi.mocked(apiClient.getChatMessages).mockResolvedValue([]);
    vi.mocked(apiClient.getSettings).mockRejectedValueOnce(new Error('Network down'));

    const { rerender } = render(
      <AIChatView onNavigateToLedger={vi.fn()} onDataMutated={vi.fn()} settingsVersion={0} />
    );

    const selectorBtn = await screen.findByRole('button', { name: /Pilih model AI/i });
    expect(selectorBtn).toHaveTextContent('Model Bawaan Platform: Auto (Rotasi Otomatis)');
    expect(screen.getByTestId('active-model-badge')).toHaveTextContent(
      'Model Bawaan Platform: Auto (Rotasi Otomatis)'
    );

    vi.mocked(apiClient.getSettings).mockResolvedValueOnce({
      telegram: { is_connected: false, telegram_chat_id: null, bot_username: 'RezekifyBot' },
      ai: {
        is_custom_ai_enabled: true,
        provider: 'CUSTOM',
        protocol: 'ANTHROPIC',
        base_url: 'https://api.anthropic.com',
        model: 'claude-3-7-sonnet-20250219',
        has_api_key: true,
        key_hint: '...4321',
        active_profile_id: 'prof-2',
        profiles: [],
        available_models: [
          {
            source: 'SYSTEM',
            profile_id: null,
            profile_name: 'Shared Platform',
            model: 'gemini-2.5-flash',
            label: 'Shared Platform (Gemini 2.5 Flash)',
          },
          {
            source: 'CUSTOM',
            profile_id: 'prof-2',
            profile_name: 'Anthropic',
            model: 'claude-3-7-sonnet-20250219',
            label: 'Anthropic · claude-3-7-sonnet-20250219',
          },
        ],
      },
    });

    rerender(
      <AIChatView onNavigateToLedger={vi.fn()} onDataMutated={vi.fn()} settingsVersion={1} />
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Pilih model AI/i })).toHaveTextContent(
        'Anthropic · claude-3-7-sonnet-20250219'
      );
      expect(screen.getByTestId('active-model-badge')).toHaveTextContent(
        'Anthropic · claude-3-7-sonnet-20250219'
      );
    });
  });

  it('keeps typed draft intact and shows feedback if switchActiveAIModel fails', async () => {
    const initialModels = [
      {
        source: 'SYSTEM' as const,
        profile_id: null,
        profile_name: 'Shared Platform',
        model: 'gemini-2.5-flash',
        label: 'Shared Platform (Gemini 2.5 Flash)',
      },
      {
        source: 'CUSTOM' as const,
        profile_id: 'prof-1',
        profile_name: 'OpenAI Personal',
        model: 'gpt-4o-mini',
        label: 'OpenAI Personal · gpt-4o-mini',
      },
    ];

    vi.mocked(apiClient.getChatMessages).mockResolvedValue([]);
    vi.mocked(apiClient.getSettings).mockResolvedValue({
      telegram: { is_connected: false, telegram_chat_id: null, bot_username: 'RezekifyBot' },
      ai: {
        is_custom_ai_enabled: false,
        provider: 'SYSTEM',
        protocol: null,
        base_url: null,
        model: 'gemini-2.5-flash',
        has_api_key: false,
        key_hint: null,
        active_profile_id: null,
        profiles: [],
        available_models: initialModels,
      },
    });
    vi.mocked(apiClient.switchActiveAIModel).mockRejectedValue(new Error('Gagal mengganti model'));

    render(<AIChatView onNavigateToLedger={vi.fn()} onDataMutated={vi.fn()} />);

    const selectorBtn = await screen.findByRole('button', { name: /Pilih model AI/i });
    const textarea = screen.getByPlaceholderText(/tanya atau catat keuangan/i) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'kopi 25rb' } });
    expect(textarea.value).toBe('kopi 25rb');

    fireEvent.click(selectorBtn);
    const openAiItem = await screen.findByRole('menuitemradio', { name: /OpenAI Personal · gpt-4o-mini/i });
    fireEvent.click(openAiItem);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Gagal mengganti model');
    });
    expect(textarea.value).toBe('kopi 25rb');
  });

  it('renders historical trace toggle without animate-pulse and uses animate-fade-in when opened', async () => {
    vi.mocked(apiClient.getChatMessages).mockResolvedValue([
      {
        id: 'msg-trace-1',
        role: 'assistant',
        content: 'Saldo BCA Anda Rp 500.000',
        created_at: new Date().toISOString(),
        metadata: {
          thought: 'Cek saldo rekening BCA terlebih dahulu',
          traces: [
            {
              hop: 1,
              tool_name: 'get_accounts',
              tool_args: { filter: 'BCA' },
              observation: 'BCA: 500000',
            },
          ],
        },
      },
    ]);

    const { container } = render(<AIChatView onNavigateToLedger={vi.fn()} onDataMutated={vi.fn()} />);

    const traceToggle = await screen.findByRole('button', { name: /Proses Berpikir & Aktivitas/i });
    const sparklesIcon = traceToggle.querySelector('svg');
    expect(sparklesIcon).not.toBeNull();
    expect(sparklesIcon).not.toHaveClass('animate-pulse');

    fireEvent.click(traceToggle);

    const thoughtHeading = await screen.findByText(/Ringkasan Pertimbangan Asisten AI/i);
    const tracePanel = thoughtHeading.closest('div')?.parentElement;
    expect(tracePanel).not.toBeNull();
    expect(tracePanel).toHaveClass('animate-fade-in');
    expect(tracePanel).not.toHaveClass('animate-in');
    expect(tracePanel).not.toHaveClass('fade-in');
    expect(container.querySelector('.animate-in')).toBeNull();
  });

  it('shows Muat pesan lebih lama when >=50 messages load, prepends older page with beforeId, and handles errors', async () => {
    const initial50 = Array.from({ length: 50 }, (_, idx) => ({
      id: `msg-${idx + 10}`,
      role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `Pesan ${idx + 10}`,
      created_at: new Date(2026, 11, 1, 10, idx).toISOString(),
    }));
    const older10 = Array.from({ length: 10 }, (_, idx) => ({
      id: `msg-${idx}`,
      role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `Pesan ${idx}`,
      created_at: new Date(2026, 11, 1, 9, idx).toISOString(),
    }));
    // Include one overlapping id ('msg-10') to confirm deduplication on prepend
    const olderWithOverlap = [...older10, initial50[0]];

    const scrollIntoViewMock = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    vi.mocked(apiClient.getChatMessages)
      .mockResolvedValueOnce(initial50)
      .mockRejectedValueOnce(new Error('Network timeout'))
      .mockResolvedValueOnce(olderWithOverlap);

    render(<AIChatView onNavigateToLedger={vi.fn()} onDataMutated={vi.fn()} />);

    const loadOlderBtn = await screen.findByRole('button', { name: /muat pesan lebih lama/i });
    expect(apiClient.getChatMessages).toHaveBeenCalledWith(50, 0);
    expect(screen.getByText('Pesan 59')).toBeInTheDocument();

    // First click fails gracefully with alert and preserves messages
    fireEvent.click(loadOlderBtn);
    await waitFor(() => {
      expect(apiClient.getChatMessages).toHaveBeenNthCalledWith(2, 50, 0, 'msg-10');
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });
    expect(screen.getByText('Pesan 59')).toBeInTheDocument();

    scrollIntoViewMock.mockClear();

    // Retry succeeds: prepends older 10 without duplicates and without jumping scroll to bottom
    fireEvent.click(screen.getByRole('button', { name: /muat pesan lebih lama/i }));
    await waitFor(() => {
      expect(apiClient.getChatMessages).toHaveBeenNthCalledWith(3, 50, 0, 'msg-10');
      expect(screen.getByText('Pesan 0')).toBeInTheDocument();
      expect(screen.getByText('Pesan 59')).toBeInTheDocument();
    });
    expect(screen.getAllByText('Pesan 10')).toHaveLength(1);
    expect(scrollIntoViewMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /muat pesan lebih lama/i })).not.toBeInTheDocument();
  });

  it('ignores stale load-older response if chat history was cleared while in-flight', async () => {
    const initial50 = Array.from({ length: 50 }, (_, idx) => ({
      id: `msg-${idx + 50}`,
      role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `Pesan ${idx + 50}`,
      created_at: new Date(2026, 11, 1, 10, idx).toISOString(),
    }));
    const older50 = Array.from({ length: 50 }, (_, idx) => ({
      id: `msg-${idx}`,
      role: 'user' as const,
      content: `Pesan Lama ${idx}`,
      created_at: new Date(2026, 11, 1, 9, idx).toISOString(),
    }));

    let resolveOlder!: (val: any) => void;
    vi.mocked(apiClient.getChatMessages)
      .mockResolvedValueOnce(initial50)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOlder = resolve;
          })
      );
    vi.mocked(apiClient.clearChatMessages).mockResolvedValueOnce({ status: 'cleared' });

    render(<AIChatView onNavigateToLedger={vi.fn()} onDataMutated={vi.fn()} />);

    const loadOlderBtn = await screen.findByRole('button', { name: /muat pesan lebih lama/i });
    fireEvent.click(loadOlderBtn);

    // Clear history while load-older request is still pending
    fireEvent.click(screen.getByRole('button', { name: /bersihkan riwayat/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Hapus Riwayat' }));

    await waitFor(() => {
      expect(apiClient.clearChatMessages).toHaveBeenCalledTimes(1);
      expect(screen.queryByText('Pesan 99')).not.toBeInTheDocument();
    });

    // Resolve stale load-older response and flush microtasks: must NOT repopulate cleared chat or re-enable load-older
    await act(async () => {
      resolveOlder(older50);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.queryByText('Pesan Lama 0')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /muat pesan lebih lama/i })).not.toBeInTheDocument();
  });

  it('scrolls inside feedScrollRef instead of calling scrollIntoView when feed overflows', async () => {
    const scrollIntoViewMock = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    vi.mocked(apiClient.getChatMessages).mockResolvedValueOnce([]);
    vi.mocked(apiClient.submitChatMessage).mockResolvedValueOnce({
      message_id: 'msg-new',
      reply: 'Siap dicatat!',
      telemetry: {
        operational_free_cash: 1500000,
        daily_safe_runway: 100000,
        days_remaining: 15,
        health_status: 'HEALTHY',
      },
    });

    render(<AIChatView onNavigateToLedger={vi.fn()} onDataMutated={vi.fn()} />);
    const feedColumn = await screen.findByTestId('chat-feed-column');
    const feedContainer = feedColumn.parentElement as HTMLDivElement;

    Object.defineProperty(feedContainer, 'scrollHeight', { configurable: true, value: 960 });
    Object.defineProperty(feedContainer, 'clientHeight', { configurable: true, value: 320 });
    feedContainer.scrollTop = 0;

    scrollIntoViewMock.mockClear();

    const textarea = screen.getByPlaceholderText(/tanya atau catat keuangan/i);
    fireEvent.change(textarea, { target: { value: 'beli kopi 20rb' } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });

    await waitFor(() => {
      expect(screen.getByText('Siap dicatat!')).toBeInTheDocument();
    });

    expect(feedContainer.scrollTop).toBe(960);
    expect(scrollIntoViewMock).not.toHaveBeenCalled();
  });

  it('forwards shared_model_id when switching between Auto and specific Shared Model and refreshes quota live after chat turn', async () => {
    const sharedModels = [
      {
        source: 'SYSTEM' as const,
        profile_id: null,
        shared_model_id: null,
        profile_name: 'Model Bawaan Platform',
        model: 'auto',
        label: 'Model Bawaan Platform: Auto (Rotasi Otomatis)',
        capabilities: ['text', 'vision', 'audio'],
      },
      {
        source: 'SYSTEM' as const,
        profile_id: null,
        shared_model_id: 'shared-model-1',
        profile_name: 'OpenAI Shared',
        model: 'gpt-4o-mini',
        label: 'OpenAI Shared · GPT-4o Mini',
        capabilities: ['text', 'vision'],
      },
    ];

    vi.mocked(apiClient.getChatMessages).mockResolvedValue([]);
    vi.mocked(apiClient.getSettings)
      .mockResolvedValueOnce({
        telegram: { is_connected: false, telegram_chat_id: null, bot_username: 'RezekifyBot' },
        ai: {
          is_custom_ai_enabled: false,
          provider: 'SYSTEM',
          protocol: null,
          base_url: null,
          model: 'auto',
          has_api_key: false,
          key_hint: null,
          active_profile_id: null,
          active_shared_model_id: null,
          shared_quota: {
            daily_limit: 30,
            used_today: 3,
            bonus_today: 0,
            remaining_today: 27,
            is_paused: false,
            is_global_cap_reached: false,
          },
          profiles: [],
          available_models: sharedModels,
        },
      })
      .mockResolvedValueOnce({
        telegram: { is_connected: false, telegram_chat_id: null, bot_username: 'RezekifyBot' },
        ai: {
          is_custom_ai_enabled: false,
          provider: 'SYSTEM',
          protocol: null,
          base_url: null,
          model: 'gpt-4o-mini',
          has_api_key: false,
          key_hint: null,
          active_profile_id: null,
          active_shared_model_id: 'shared-model-1',
          shared_quota: {
            daily_limit: 30,
            used_today: 4,
            bonus_today: 0,
            remaining_today: 26,
            is_paused: false,
            is_global_cap_reached: false,
          },
          profiles: [],
          available_models: sharedModels,
        },
      });

    vi.mocked(apiClient.switchActiveAIModel).mockResolvedValue({
      is_custom_ai_enabled: false,
      provider: 'SYSTEM',
      protocol: null,
      base_url: null,
      model: 'gpt-4o-mini',
      has_api_key: false,
      key_hint: null,
      active_profile_id: null,
      active_shared_model_id: 'shared-model-1',
      shared_quota: {
        daily_limit: 30,
        used_today: 3,
        bonus_today: 0,
        remaining_today: 27,
        is_paused: false,
        is_global_cap_reached: false,
      },
      profiles: [],
      available_models: sharedModels,
    });

    vi.mocked(apiClient.submitChatMessage).mockResolvedValue({
      reply: 'Saldo Anda aman.',
      message_id: 'msg-q1',
    });

    render(
      <ToastProvider>
        <AIChatView onNavigateToLedger={vi.fn()} onDataMutated={vi.fn()} />
      </ToastProvider>
    );

    expect(await screen.findByTestId('shared-quota-badge')).toHaveTextContent('Kuota Harian: 27/30');

    const selectorBtn = screen.getByRole('button', { name: /Pilih model AI/i });
    fireEvent.click(selectorBtn);
    const sharedModelItem = await screen.findByRole('menuitemradio', { name: /OpenAI Shared · GPT-4o Mini/i });
    fireEvent.click(sharedModelItem);

    await waitFor(() => {
      expect(apiClient.switchActiveAIModel).toHaveBeenCalledWith({
        provider: 'SYSTEM',
        profile_id: null,
        shared_model_id: 'shared-model-1',
        model: 'gpt-4o-mini',
      });
      expect(screen.getByTestId('active-model-badge')).toHaveTextContent('OpenAI Shared · GPT-4o Mini');
    });

    const textarea = screen.getByPlaceholderText(/tanya atau catat keuangan/i);
    fireEvent.change(textarea, { target: { value: 'cek saldo' } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });

    await waitFor(() => {
      expect(screen.getByTestId('shared-quota-badge')).toHaveTextContent('Kuota Harian: 26/30');
    });
  });

  it('shows Muse exhibition model option with its own description and switches to model muse', async () => {
    vi.mocked(apiClient.getChatMessages).mockResolvedValue([]);
    vi.mocked(apiClient.getSettings).mockResolvedValue(settingsWithActiveModel('auto'));
    vi.mocked(apiClient.switchActiveAIModel).mockResolvedValue(
      settingsWithActiveModel('muse').ai
    );

    render(
      <ToastProvider>
        <AIChatView onNavigateToLedger={vi.fn()} onDataMutated={vi.fn()} />
      </ToastProvider>
    );

    const selectorBtn = await screen.findByRole('button', { name: /Pilih model AI/i });
    fireEvent.click(selectorBtn);

    const museItem = await screen.findByRole('menuitemradio', { name: /Muse \(Agen Pameran\)/i });
    expect(museItem).toHaveTextContent('Agen Muse khusus pameran · Teks/Visi');
    expect(museItem).not.toHaveTextContent('Rotasi key & model otomatis');

    fireEvent.click(museItem);

    await waitFor(() => {
      expect(apiClient.switchActiveAIModel).toHaveBeenCalledWith({
        provider: 'SYSTEM',
        profile_id: null,
        shared_model_id: null,
        model: 'muse',
      });
      expect(screen.getByTestId('active-model-badge')).toHaveTextContent('Muse (Agen Pameran)');
    });
  });

  it('shows staged waiting labels while Muse model is processing', async () => {
    vi.mocked(apiClient.getChatMessages).mockResolvedValue([]);
    vi.mocked(apiClient.getSettings).mockResolvedValue(settingsWithActiveModel('muse'));
    let resolveSubmit!: (val: any) => void;
    vi.mocked(apiClient.submitChatMessage).mockImplementation(
      () => new Promise((res) => { resolveSubmit = res; })
    );

    render(<AIChatView onNavigateToLedger={vi.fn()} onDataMutated={vi.fn()} />);
    expect(await screen.findByTestId('active-model-badge')).toHaveTextContent('Muse (Agen Pameran)');

    vi.useFakeTimers();
    try {
      const textarea = screen.getByPlaceholderText(/tanya atau catat keuangan/i);
      fireEvent.change(textarea, { target: { value: 'kopi 20rb tunai' } });
      fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });

      expect(screen.getByText('Mengantre ke Muse...')).toBeInTheDocument();

      act(() => { vi.advanceTimersByTime(3000); });
      expect(screen.getByText('Muse sedang membaca...')).toBeInTheDocument();

      act(() => { vi.advanceTimersByTime(17000); });
      expect(screen.getByText('Muse sedang membaca...')).toBeInTheDocument();

      act(() => { vi.advanceTimersByTime(1000); });
      expect(
        screen.getByText('Masih menunggu Muse, antrean pameran bisa agak lama...')
      ).toBeInTheDocument();

      await act(async () => {
        resolveSubmit({ reply: 'Draf kopi siap dikonfirmasi', message_id: 'muse-1' });
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(screen.getByText('Draf kopi siap dikonfirmasi')).toBeInTheDocument();
      expect(
        screen.queryByText('Masih menunggu Muse, antrean pameran bisa agak lama...')
      ).not.toBeInTheDocument();
      expect(screen.queryByTestId('bridge-fallback-hint')).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the legacy loading label when the active model is not Muse, however long it takes', async () => {
    vi.mocked(apiClient.getChatMessages).mockResolvedValue([]);
    vi.mocked(apiClient.getSettings).mockResolvedValue(settingsWithActiveModel('auto'));
    let resolveSubmit!: (val: any) => void;
    vi.mocked(apiClient.submitChatMessage).mockImplementation(
      () => new Promise((res) => { resolveSubmit = res; })
    );

    render(<AIChatView onNavigateToLedger={vi.fn()} onDataMutated={vi.fn()} />);
    expect(await screen.findByTestId('active-model-badge')).toHaveTextContent(/Auto/);

    vi.useFakeTimers();
    try {
      const textarea = screen.getByPlaceholderText(/tanya atau catat keuangan/i);
      fireEvent.change(textarea, { target: { value: 'cek saldo' } });
      fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });

      expect(screen.getByText('Memproses pesan...')).toBeInTheDocument();
      act(() => { vi.advanceTimersByTime(25000); });
      expect(screen.getByText('Memproses pesan...')).toBeInTheDocument();
      expect(screen.queryByText(/Muse/)).not.toBeInTheDocument();

      await act(async () => {
        resolveSubmit({ reply: 'Saldo aman', message_id: 'auto-1' });
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(screen.getByText('Saldo aman')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the fallback reply once, without a duplicate hint outside the bubble', async () => {
    vi.mocked(apiClient.getChatMessages).mockResolvedValue([]);
    vi.mocked(apiClient.getSettings).mockResolvedValue(settingsWithActiveModel('muse'));
    vi.mocked(apiClient.submitChatMessage).mockResolvedValue({
      reply: 'Muse sedang tidak bisa menjawab saat ini.',
      message_id: 'muse-fallback-1',
      bridge_fallback: true,
    });

    render(<AIChatView onNavigateToLedger={vi.fn()} onDataMutated={vi.fn()} />);
    expect(await screen.findByTestId('active-model-badge')).toHaveTextContent('Muse (Agen Pameran)');

    const textarea = screen.getByPlaceholderText(/tanya atau catat keuangan/i);
    fireEvent.change(textarea, { target: { value: 'kopi 20rb tunai' } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });

    expect(await screen.findByText('Muse sedang tidak bisa menjawab saat ini.')).toBeInTheDocument();
    expect(screen.getAllByText(/Muse sedang tidak bisa menjawab/i)).toHaveLength(1);
    expect(screen.queryByTestId('bridge-fallback-hint')).not.toBeInTheDocument();
  });
});
