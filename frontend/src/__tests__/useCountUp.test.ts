import { renderHook, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { useCountUp } from '../hooks/useCountUp';

describe('useCountUp', () => {
  const originalMatchMedia = window.matchMedia;

  afterEach(() => {
    window.matchMedia = originalMatchMedia;
    vi.restoreAllMocks();
  });
  it('returns initial and target string formatted appropriately', async () => {
    const { result } = renderHook(() => useCountUp(100, { suffix: '%' }));

    expect(result.current.ref).toBeDefined();
    expect(result.current.count).toBe('0%');

    await waitFor(() => {
      expect(result.current.count).toBe('100%');
    });
  });

  it('formats decimals, prefix, and custom suffix correctly', async () => {
    const { result } = renderHook(() =>
      useCountUp(3.5, { decimals: 1, suffix: 'x' })
    );

    expect(result.current.count).toBe('0.0x');

    await waitFor(() => {
      expect(result.current.count).toBe('3.5x');
    });
  });

  it('formats complex suffixes such as "x Lipat" and "/7"', async () => {
    const { result: lipatResult } = renderHook(() =>
      useCountUp(2, { suffix: 'x Lipat' })
    );
    expect(lipatResult.current.count).toBe('0x Lipat');
    await waitFor(() => {
      expect(lipatResult.current.count).toBe('2x Lipat');
    });

    const { result: hoursResult } = renderHook(() =>
      useCountUp(24, { suffix: '/7' })
    );
    expect(hoursResult.current.count).toBe('0/7');
    await waitFor(() => {
      expect(hoursResult.current.count).toBe('24/7');
    });
  });

  it('snaps immediately to formatted endValue when prefers-reduced-motion is active', () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const { result: autoResult } = renderHook(() =>
      useCountUp(100, { suffix: '%' })
    );
    expect(autoResult.current.count).toBe('100%');

    const { result: hoursResult } = renderHook(() =>
      useCountUp(24, { suffix: '/7' })
    );
    expect(hoursResult.current.count).toBe('24/7');
  });
});
