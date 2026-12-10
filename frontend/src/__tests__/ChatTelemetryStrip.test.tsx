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
});
