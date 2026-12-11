import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SharedProvidersTab,
  getModelEffectiveStatus,
} from '../components/admin/SharedProvidersTab';
import * as adminApi from '../services/adminApi';
import type { SharedProviderResponse } from '../types/api';

vi.mock('../services/adminApi', () => ({
  addSharedKey: vi.fn(),
  addSharedModel: vi.fn(),
  batchAddSharedModels: vi.fn(),
  createSharedProvider: vi.fn(),
  deleteSharedKey: vi.fn(),
  deleteSharedModel: vi.fn(),
  deleteSharedProvider: vi.fn(),
  discoverProviderModels: vi.fn(),
  testSharedProvider: vi.fn(),
  updateSharedKey: vi.fn(),
  updateSharedModel: vi.fn(),
  updateSharedProvider: vi.fn(),
}));

const baseProvider: SharedProviderResponse = {
  id: 'prov-1',
  name: 'Open Router',
  protocol: 'OPENAI',
  base_url: 'https://openrouter.ai/api/v1',
  priority: 100,
  is_enabled: false,
  created_at: '2026-12-11T01:00:00Z',
  updated_at: '2026-12-11T01:00:00Z',
  keys: [
    {
      id: 'key-1',
      provider_id: 'prov-1',
      label: 'pub',
      key_hint: '...7035',
      is_enabled: true,
      is_in_cooldown: false,
      cooldown_remaining_seconds: 0,
      cooldown_until: null,
      failure_count: 0,
      last_error: null,
      last_used_at: null,
      created_at: '2026-12-11T01:00:00Z',
    },
  ],
  models: [
    {
      id: 'model-1',
      provider_id: 'prov-1',
      model_name: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
      display_name: 'NVIDIA: Nemotron 3 Nano Omni (free)',
      supports_text: true,
      supports_vision: true,
      supports_audio: true,
      priority: 100,
      is_enabled: false,
      is_user_selectable: false,
      created_at: '2026-12-11T01:00:00Z',
    },
  ],
};

const renderTab = (provider: SharedProviderResponse = baseProvider) =>
  render(<SharedProvidersTab providers={[provider]} onRefresh={vi.fn().mockResolvedValue(undefined)} />);

const readyProvider: SharedProviderResponse = {
  ...baseProvider,
  id: 'prov-2',
  name: 'Groq Cloud',
  base_url: 'https://api.groq.com/openai/v1',
  is_enabled: true,
  keys: [{ ...baseProvider.keys[0], id: 'key-2', provider_id: 'prov-2' }],
  models: [
    {
      ...baseProvider.models[0],
      id: 'model-2',
      provider_id: 'prov-2',
      model_name: 'llama-3.3-70b-versatile',
      display_name: 'Llama 3.3 70B',
      is_enabled: true,
      is_user_selectable: true,
    },
  ],
};

const renderProviders = (providers: SharedProviderResponse[]) =>
  render(<SharedProvidersTab providers={providers} onRefresh={vi.fn().mockResolvedValue(undefined)} />);

const expandProvider = (name: string) => {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`Buka detail provider ${name}`, 'i') }));
};

describe('getModelEffectiveStatus', () => {
  it('maps the execution gate to an explicit effective status', () => {
    const model = baseProvider.models[0];
    const on = { ...baseProvider, is_enabled: true };
    expect(getModelEffectiveStatus(baseProvider, model).label).toBe(
      'Tidak dipakai: provider nonaktif'
    );
    expect(getModelEffectiveStatus(on, model).label).toBe('Tidak dipakai: model nonaktif');
    expect(getModelEffectiveStatus(on, { ...model, is_enabled: true }).label).toBe(
      'Hanya rotasi Auto'
    );
    expect(
      getModelEffectiveStatus(on, { ...model, is_enabled: true, is_user_selectable: true }).label
    ).toBe('Siap dipilih user');
  });

  it('does not call a model ready when text is unsupported or no key is healthy', () => {
    const model = {
      ...baseProvider.models[0],
      is_enabled: true,
      is_user_selectable: true,
    };
    const on = { ...baseProvider, is_enabled: true };
    expect(
      getModelEffectiveStatus(on, { ...model, supports_text: false }).label
    ).toBe('Tidak dipakai: teks tidak didukung');
    const cooling = {
      ...on,
      keys: [{ ...baseProvider.keys[0], is_in_cooldown: true, cooldown_remaining_seconds: 240 }],
    };
    expect(getModelEffectiveStatus(cooling, model).label).toBe(
      'Tidak dipakai: kunci sedang cooldown'
    );
    const noKey = { ...on, keys: [{ ...baseProvider.keys[0], is_enabled: false }] };
    expect(getModelEffectiveStatus(noKey, model).label).toBe(
      'Tidak dipakai: tidak ada kunci aktif'
    );
  });
});

describe('SharedProvidersTab activation clarity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(adminApi.updateSharedProvider).mockResolvedValue(baseProvider);
    vi.mocked(adminApi.updateSharedModel).mockResolvedValue(baseProvider.models[0]);
    vi.mocked(adminApi.addSharedModel).mockResolvedValue(baseProvider.models[0]);
  });

  it('offers an explicit provider Aktifkan switch in the header and calls the update API', async () => {
    renderTab();
    const toggle = screen.getByRole('switch', { name: /Aktifkan provider Open Router/i });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(adminApi.updateSharedProvider).toHaveBeenCalledWith('prov-1', { is_enabled: true })
    );
  });

  it('labels model controls by meaning, explains Auto-only, and shows effective status', async () => {
    renderTab();
    expandProvider('Open Router');
    const row = screen.getByTestId('shared-model-row-model-1');
    expect(within(row).getByText('Tidak dipakai: provider nonaktif')).toBeInTheDocument();
    expect(
      within(row).getByText(/hanya ikut rotasi Auto dan tidak muncul di pemilih model chat/i)
    ).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Auto Saja' })).not.toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Nonaktif' })).not.toBeInTheDocument();

    const selectable = within(row).getByRole('switch', { name: /Bisa dipilih user/i });
    expect(selectable).not.toBeChecked();
    fireEvent.click(selectable);
    await waitFor(() =>
      expect(adminApi.updateSharedModel).toHaveBeenCalledWith('model-1', {
        is_user_selectable: true,
      })
    );

    const active = within(row).getByRole('switch', { name: /Aktifkan model/i });
    fireEvent.click(active);
    await waitFor(() =>
      expect(adminApi.updateSharedModel).toHaveBeenCalledWith('model-1', { is_enabled: true })
    );
  });

  it('shows Siap dipilih user when all three flags are on', () => {
    renderTab({
      ...baseProvider,
      is_enabled: true,
      models: [{ ...baseProvider.models[0], is_enabled: true, is_user_selectable: true }],
    });
    expandProvider('Open Router');
    expect(
      within(screen.getByTestId('shared-model-row-model-1')).getByText('Siap dipilih user')
    ).toBeInTheDocument();
    expect(
      screen.getByRole('switch', { name: /Nonaktifkan provider Open Router/i })
    ).toBeChecked();
  });

  it('defaults a new model to active and user-selectable', async () => {
    renderTab({ ...baseProvider, is_enabled: true });
    expandProvider('Open Router');
    expect(screen.getByRole('switch', { name: /Model baru bisa dipilih user/i })).toBeChecked();
    fireEvent.change(screen.getByLabelText('Kode Model'), {
      target: { value: 'gemini-2.5-flash' },
    });
    fireEvent.change(screen.getByLabelText('Nama Tampilan Model'), {
      target: { value: 'Gemini 2.5 Flash' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Tambah Model/i }));
    await waitFor(() =>
      expect(adminApi.addSharedModel).toHaveBeenCalledWith(
        'prov-1',
        expect.objectContaining({ is_enabled: true, is_user_selectable: true })
      )
    );
  });
});

describe('SharedProvidersTab accordion, search, and status filter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(adminApi.updateSharedProvider).mockResolvedValue(baseProvider);
    vi.mocked(adminApi.updateSharedModel).mockResolvedValue(baseProvider.models[0]);
  });

  it('keeps provider detail closed by default and opens it from the header toggle', () => {
    renderProviders([baseProvider, readyProvider]);
    expect(screen.getByRole('heading', { name: 'Open Router' })).toBeInTheDocument();
    expect(screen.getAllByText(/1 model/).length).toBe(2);
    expect(screen.getAllByText(/1 kunci/).length).toBe(2);
    expect(screen.queryByTestId('shared-model-row-model-1')).not.toBeInTheDocument();
    expect(screen.queryByText(/Kunci API Provider/)).not.toBeInTheDocument();

    const toggle = screen.getByRole('button', { name: /Buka detail provider Open Router/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(screen.getByTestId('shared-model-row-model-1')).toBeInTheDocument();
    expect(screen.getByText(/Kunci API Provider \(1\)/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Tutup detail provider Open Router/i }));
    expect(screen.queryByTestId('shared-model-row-model-1')).not.toBeInTheDocument();
  });

  it('keeps the header activation switch working while detail is closed', async () => {
    renderProviders([baseProvider]);
    expect(screen.queryByTestId('shared-model-row-model-1')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: /Aktifkan provider Open Router/i }));
    await waitFor(() =>
      expect(adminApi.updateSharedProvider).toHaveBeenCalledWith('prov-1', { is_enabled: true })
    );
    expect(screen.queryByTestId('shared-model-row-model-1')).not.toBeInTheDocument();
  });

  it('searching a model name filters other providers out and reveals the matching model', () => {
    renderProviders([baseProvider, readyProvider]);
    fireEvent.change(screen.getByPlaceholderText(/Cari nama provider atau model/i), {
      target: { value: 'llama' },
    });
    expect(screen.queryByRole('heading', { name: 'Open Router' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Groq Cloud' })).toBeInTheDocument();
    expect(
      within(screen.getByTestId('shared-model-row-model-2')).getByText('Siap dipilih user')
    ).toBeInTheDocument();
  });

  it('searching a provider name filters other providers out', () => {
    renderProviders([baseProvider, readyProvider]);
    fireEvent.change(screen.getByPlaceholderText(/Cari nama provider atau model/i), {
      target: { value: 'open router' },
    });
    expect(screen.getByRole('heading', { name: 'Open Router' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Groq Cloud' })).not.toBeInTheDocument();
  });

  it('filters providers by status, including ready-for-user', () => {
    renderProviders([baseProvider, readyProvider]);
    const select = screen.getByRole('button', { name: /Filter status/i });

    fireEvent.click(select);
    fireEvent.click(screen.getByRole('option', { name: 'Aktif' }));
    expect(screen.queryByRole('heading', { name: 'Open Router' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Groq Cloud' })).toBeInTheDocument();

    fireEvent.click(select);
    fireEvent.click(screen.getByRole('option', { name: 'Nonaktif' }));
    expect(screen.getByRole('heading', { name: 'Open Router' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Groq Cloud' })).not.toBeInTheDocument();

    fireEvent.click(select);
    fireEvent.click(screen.getByRole('option', { name: 'Siap dipilih user' }));
    expect(screen.queryByRole('heading', { name: 'Open Router' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Groq Cloud' })).toBeInTheDocument();
  });

  it('shows an honest empty state with a filter reset', () => {
    renderProviders([baseProvider, readyProvider]);
    const search = screen.getByPlaceholderText(/Cari nama provider atau model/i);
    fireEvent.change(search, { target: { value: 'tidak-ada-provider-ini' } });
    expect(screen.getByText(/Tidak ada provider yang cocok/i)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Open Router' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Reset filter/i }));
    expect(screen.getByRole('heading', { name: 'Open Router' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Groq Cloud' })).toBeInTheDocument();
    expect(search).toHaveValue('');
  });
});
