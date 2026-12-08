import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TopCategoriesCard } from '../components/TopCategoriesCard';
import * as apiClient from '../services/apiClient';

describe('TopCategoriesCard Component', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('renders nothing while fetching (data is null)', () => {
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(() => new Promise(() => {}));
    const { container } = render(<TopCategoriesCard />);
    expect(container.firstChild).toBeNull();
  });

  it('renders empty state card when monthly spending has no items', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockResolvedValue({
      period: 'monthly',
      total_spent: 0,
      items: [],
    });

    render(<TopCategoriesCard />);

    await waitFor(() => {
      expect(screen.getByTestId('top-categories-card')).toBeInTheDocument();
      expect(screen.getByText('Kategori Teratas')).toBeInTheDocument();
      expect(
        screen.getByText('Belum ada pengeluaran tercatat pada periode ini.')
      ).toBeInTheDocument();
    });
  });

  it('renders populated top spending categories with budget progress bars', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockResolvedValue({
      period: 'monthly',
      total_spent: 1500000,
      items: [
        {
          category_id: 'cat-1',
          category_name: 'Makanan',
          amount: 1000000,
          percentage: 67,
          color: '#14b8a6',
          budget_limit: 1200000,
          budget_spent_pct: 83,
          budget_status: 'WARNING',
        },
        {
          category_id: 'cat-2',
          category_name: 'Transportasi',
          amount: 500000,
          percentage: 33,
          color: '#3b82f6',
          budget_limit: null,
          budget_spent_pct: null,
          budget_status: null,
        },
      ],
    });

    render(<TopCategoriesCard />);

    await waitFor(() => {
      expect(screen.getByText('Makanan')).toBeInTheDocument();
      expect(screen.getByText('Waspada')).toBeInTheDocument();
      expect(screen.getByText('Transportasi')).toBeInTheDocument();
      expect(screen.getByText(/83% terpakai/i)).toBeInTheDocument();
      expect(screen.getByText(/33% dari pengeluaran siklus/i)).toBeInTheDocument();
    });
  });
});
