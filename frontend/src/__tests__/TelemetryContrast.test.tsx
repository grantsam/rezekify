import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { RunwayMetricCard } from '../components/RunwayMetricCard';
import { UpcomingBillsCard } from '../components/UpcomingBillsCard';
import { MemoryRouter } from 'react-router-dom';

describe('Telemetry Contrast & Dual-Theme Calibration', () => {
  it('RunwayMetricCard uses high-contrast light and dark paired classes for safe status', () => {
    render(
      <MemoryRouter>
        <RunwayMetricCard
          summary={{
            daily_runway: 125000,
            status: 'HEALTHY',
            days_remaining: 20,
            safe_to_spend_today: 125000,
            total_liquid_balance: 2500000,
            total_allocated_vaults: 500000,
            emergency_fund_balance: 1000000,
            impending_bills_total: 0,
            currency: 'IDR',
          }}
          isLoading={false}
          onSimulatePurchase={() => {}}
        />
      </MemoryRouter>
    );

    const runwayValue = screen.getByTestId('runway-daily-value');
    // Must contain both light high-contrast shade and dark luminous tint
    expect(runwayValue.className).toMatch(/text-emerald-700|text-emerald-800/);
    expect(runwayValue.className).toMatch(/dark:text-emerald-400|dark:text-emerald-300/);
  });

  it('UpcomingBillsCard uses deep amber in light mode to prevent washout', () => {
    render(
      <MemoryRouter>
        <UpcomingBillsCard
          bills={[
            {
              vault_id: 'v-1',
              name: 'Tagihan Listrik',
              target_amount: 350000,
              current_balance: 0,
              due_date: '2026-10-30',
              days_until_due: 3,
              is_locked: false,
            },
          ]}
          isLoading={false}
        />
      </MemoryRouter>
    );

    const alertBanner = screen.getByTestId('upcoming-bills-banner');
    expect(alertBanner.className).toMatch(/text-amber-800|text-amber-900/);
    expect(alertBanner.className).toMatch(/dark:text-amber-300|dark:text-amber-400/);
  });
});
