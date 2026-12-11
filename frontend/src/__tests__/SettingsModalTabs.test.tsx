import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SettingsModal } from '../components/SettingsModal';
import * as apiClient from '../services/apiClient';

describe('SettingsModal tab bar layout', () => {
  const mockSettings = {
    telegram: { is_connected: false, telegram_chat_id: null, bot_username: 'RezekifyBot' },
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

  it('renders 3 tab buttons with correct aria-pressed state', async () => {
    render(<SettingsModal isOpen={true} onClose={vi.fn()} />);

    const telegram = await screen.findByRole('button', { name: /Integrasi Telegram/i });
    const ai = screen.getByRole('button', { name: /Asisten AI & Kunci Pribadi/i });
    const profile = screen.getByRole('button', { name: /Siklus & Batas Waspada/i });

    expect(telegram).toHaveAttribute('aria-pressed', 'true');
    expect(ai).toHaveAttribute('aria-pressed', 'false');
    expect(profile).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(ai);
    expect(ai).toHaveAttribute('aria-pressed', 'true');
    expect(telegram).toHaveAttribute('aria-pressed', 'false');
  });

  it('shows mobile labels below sm breakpoint and desktop labels at sm and up', async () => {
    render(<SettingsModal isOpen={true} onClose={vi.fn()} />);
    await screen.findByRole('button', { name: /Integrasi Telegram/i });

    for (const label of ['Telegram', 'Kunci AI', 'Siklus']) {
      expect(screen.getByText(label)).toHaveClass('sm:hidden');
    }
    for (const label of ['Integrasi Telegram', 'Asisten AI & Kunci Pribadi', 'Siklus & Batas Waspada']) {
      expect(screen.getByText(label)).toHaveClass('hidden', 'sm:inline');
    }
  });

  it('tab bar container does not shrink inside the scrolling ModalBody', async () => {
    render(<SettingsModal isOpen={true} onClose={vi.fn()} />);

    const telegram = await screen.findByRole('button', { name: /Integrasi Telegram/i });
    const tabBar = telegram.parentElement;
    expect(tabBar).not.toBeNull();
    // ModalBody is a flex column; without shrink-0 the overflow-hidden tab bar
    // collapses vertically on short viewports / with the virtual keyboard open.
    expect(tabBar).toHaveClass('shrink-0');
  });

  it('feedback banner does not shrink inside the scrolling ModalBody', async () => {
    vi.spyOn(apiClient, 'getTelegramPairingCode').mockResolvedValue({ pairing_code: 'DK-9911' });
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('Clipboard blocked')) },
      writable: true,
      configurable: true,
    });

    render(<SettingsModal isOpen={true} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Dapatkan Kode Pairing/i }));
    await waitFor(() => expect(screen.getByText('DK-9911')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Salin kode pairing/i }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveClass('shrink-0');
  });
});
