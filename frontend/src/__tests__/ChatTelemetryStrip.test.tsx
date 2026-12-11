import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { ChatTelemetryStrip } from '../components/ChatTelemetryStrip';
import { TelemetrySnapshot } from '../types/api';

describe('ChatTelemetryStrip Component', () => {
  const sampleTelemetry: TelemetrySnapshot = {
    operational_free_cash: 1740000,
    daily_safe_runway: 145000,
    days_remaining: 12,
    health_status: 'HEALTHY',
  };

  it('renders operational free cash, daily safe runway, days remaining, and Indonesian health badge with accessible contrast', () => {
    render(<ChatTelemetryStrip telemetry={sampleTelemetry} onResetChat={vi.fn()} />);
    expect(screen.getByText('Saldo Bebas Pakai')).toBeInTheDocument();
    expect(screen.getByText('Batas Aman Harian')).toBeInTheDocument();
    expect(screen.getByText(/Rp\s*1[.,]740[.,]000/)).toBeInTheDocument();
    expect(screen.getByText(/Rp\s*145[.,]000/)).toBeInTheDocument();
    expect(screen.getByText(/12 hari/i)).toBeInTheDocument();
    expect(screen.getByText('Aman')).toBeInTheDocument();
    expect(screen.getByText('Saldo Bebas Pakai')).toHaveClass('text-slate-600');
  });

  it('renders Indonesian status badges for WARNING and CRITICAL health states', () => {
    const { rerender } = render(
      <ChatTelemetryStrip
        telemetry={{ ...sampleTelemetry, health_status: 'WARNING' }}
        onResetChat={vi.fn()}
      />
    );
    expect(screen.getByText('Waspada')).toBeInTheDocument();

    rerender(
      <ChatTelemetryStrip
        telemetry={{ ...sampleTelemetry, health_status: 'CRITICAL' }}
        onResetChat={vi.fn()}
      />
    );
    expect(screen.getByText('Hemat Ketat')).toBeInTheDocument();
  });

  it('triggers onResetChat when reset button is clicked', async () => {
    const handleReset = vi.fn().mockResolvedValue(undefined);
    render(<ChatTelemetryStrip telemetry={sampleTelemetry} onResetChat={handleReset} />);
    const resetBtn = screen.getByRole('button', { name: /bersihkan riwayat/i });
    fireEvent.click(resetBtn);
    expect(handleReset).toHaveBeenCalledTimes(1);
  });

  it('renders provider badge when provided', () => {
    render(<ChatTelemetryStrip telemetry={sampleTelemetry} onResetChat={vi.fn()} providerLabel="CUSTOM BYOK" />);
    expect(screen.getByText('CUSTOM BYOK')).toBeInTheDocument();
  });

  it('keeps the full model label readable on mobile instead of truncating it', () => {
    render(
      <ChatTelemetryStrip
        telemetry={sampleTelemetry}
        onResetChat={vi.fn()}
        providerLabel="Model Bawaan Platform: Auto (Rotasi Otomatis)"
      />
    );
    const badge = screen.getByTestId('active-model-badge');
    expect(badge).toHaveTextContent('Model Bawaan Platform: Auto (Rotasi Otomatis)');
    // Mobile: label wraps in full; truncation only from sm up.
    expect(badge.className).toContain('whitespace-normal');
    expect(badge.className).not.toContain('max-w-[140px]');
    expect(badge.className.split(' ')).not.toContain('truncate');
  });

  it('wraps telemetry labels and values on mobile instead of ellipsizing them', () => {
    render(<ChatTelemetryStrip telemetry={sampleTelemetry} onResetChat={vi.fn()} />);
    // Full labels and values stay in the DOM and may wrap on narrow screens.
    for (const text of ['Saldo Bebas Pakai', 'Batas Aman Harian', 'Sisa Siklus']) {
      const label = screen.getByText(text);
      expect(label.className.split(' ')).not.toContain('truncate');
      expect(label.className).toContain('whitespace-normal');
    }
    expect(screen.getByText(/12 hari tersisa/i).className.split(' ')).not.toContain('truncate');
  });

  it('renders placeholder or fallback values when telemetry is null', () => {
    render(<ChatTelemetryStrip telemetry={null} onResetChat={vi.fn()} />);
    expect(screen.getByText(/memuat data/i)).toBeInTheDocument();
  });

  it('uses animate-pulse instead of animate-ping on loading dot when telemetry is null', () => {
    const { container } = render(<ChatTelemetryStrip telemetry={null} onResetChat={vi.fn()} />);
    expect(container.querySelector('.animate-ping')).toBeNull();
    expect(container.querySelector('.animate-pulse')).not.toBeNull();
  });

  it('renders back button and triggers onNavigateToOverview when provided', () => {
    const handleNavigate = vi.fn();
    render(
      <ChatTelemetryStrip
        telemetry={sampleTelemetry}
        onResetChat={vi.fn()}
        onNavigateToOverview={handleNavigate}
      />
    );
    const backBtn = screen.getByRole('button', { name: /kembali ke ringkasan/i });
    expect(backBtn).toBeInTheDocument();
    expect(screen.getByText('Ringkasan')).toBeInTheDocument();
    fireEvent.click(backBtn);
    expect(handleNavigate).toHaveBeenCalledTimes(1);
  });

  it('does not render back button when onNavigateToOverview is not provided', () => {
    render(<ChatTelemetryStrip telemetry={sampleTelemetry} onResetChat={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /kembali ke ringkasan/i })).not.toBeInTheDocument();
  });

  it('renders Shared Quota badge states for active quota, paused, exhausted, and BYOK custom key', () => {
    const { rerender } = render(
      <ChatTelemetryStrip
        telemetry={sampleTelemetry}
        onResetChat={vi.fn()}
        sharedQuota={{
          daily_limit: 30,
          used_today: 3,
          bonus_today: 0,
          remaining_today: 27,
          is_paused: false,
          is_global_cap_reached: false,
        }}
      />
    );
    expect(screen.getByTestId('shared-quota-badge')).toHaveTextContent('Kuota Harian: 27/30');

    rerender(
      <ChatTelemetryStrip
        telemetry={sampleTelemetry}
        onResetChat={vi.fn()}
        sharedQuota={{
          daily_limit: 30,
          used_today: 3,
          bonus_today: 0,
          remaining_today: 27,
          is_paused: true,
          is_global_cap_reached: false,
        }}
      />
    );
    expect(screen.getByTestId('shared-quota-badge')).toHaveTextContent('Shared AI Dijeda');

    rerender(
      <ChatTelemetryStrip
        telemetry={sampleTelemetry}
        onResetChat={vi.fn()}
        sharedQuota={{
          daily_limit: 30,
          used_today: 30,
          bonus_today: 0,
          remaining_today: 0,
          is_paused: false,
          is_global_cap_reached: false,
        }}
      />
    );
    expect(screen.getByTestId('shared-quota-badge')).toHaveTextContent('Kuota Habis');

    rerender(
      <ChatTelemetryStrip
        telemetry={sampleTelemetry}
        onResetChat={vi.fn()}
        isCustomAiEnabled={true}
        sharedQuota={{
          daily_limit: 30,
          used_today: 30,
          bonus_today: 0,
          remaining_today: 0,
          is_paused: true,
          is_global_cap_reached: true,
        }}
      />
    );
    expect(screen.getByTestId('shared-quota-badge')).toHaveTextContent('Kunci Pribadi');
  });
});
