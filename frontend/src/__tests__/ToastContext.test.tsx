import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider, useToast } from '../context/ToastContext';

const ToastTrigger = () => {
  const { showToast } = useToast();
  return (
    <div>
      <button
        type="button"
        onClick={() => showToast({ type: 'success', message: 'Berhasil disimpan.' })}
      >
        Trigger Success
      </button>
      <button
        type="button"
        onClick={() => showToast({ type: 'info', message: 'Informasi terbaru.' })}
      >
        Trigger Info
      </button>
      <button
        type="button"
        onClick={() => showToast({ type: 'error', message: 'Terjadi kegagalan.' })}
      >
        Trigger Error
      </button>
    </div>
  );
};

describe('ToastContext', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders role="status" for success/info and role="alert" for error with accessible viewport', () => {
    render(
      <ToastProvider>
        <ToastTrigger />
      </ToastProvider>
    );

    const viewport = screen.getByTestId('toast-viewport');
    expect(viewport).toHaveAttribute('aria-live', 'polite');

    fireEvent.click(screen.getByRole('button', { name: 'Trigger Success' }));
    const successToast = screen.getByRole('status');
    expect(successToast).toHaveTextContent('Berhasil disimpan.');

    fireEvent.click(screen.getByRole('button', { name: 'Trigger Error' }));
    const errorToast = screen.getByRole('alert');
    expect(errorToast).toHaveTextContent('Terjadi kegagalan.');

    fireEvent.click(screen.getByRole('button', { name: 'Trigger Info' }));
    const statuses = screen.getAllByRole('status');
    expect(statuses).toHaveLength(2);
    expect(statuses[1]).toHaveTextContent('Informasi terbaru.');
  });

  it('dismisses manually via close button and auto-dismisses after 4 seconds', () => {
    vi.useFakeTimers();

    render(
      <ToastProvider>
        <ToastTrigger />
      </ToastProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Trigger Success' }));
    expect(screen.getByText('Berhasil disimpan.')).toBeInTheDocument();

    const closeBtn = screen.getByRole('button', { name: 'Tutup notifikasi' });
    fireEvent.click(closeBtn);
    expect(screen.queryByText('Berhasil disimpan.')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Trigger Error' }));
    expect(screen.getByText('Terjadi kegagalan.')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(3999);
    });
    expect(screen.getByText('Terjadi kegagalan.')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByText('Terjadi kegagalan.')).not.toBeInTheDocument();
  });

  it('no-ops safely when useToast is called outside ToastProvider', () => {
    render(<ToastTrigger />);

    expect(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Trigger Success' }));
      fireEvent.click(screen.getByRole('button', { name: 'Trigger Error' }));
    }).not.toThrow();

    expect(screen.queryByTestId('toast-viewport')).not.toBeInTheDocument();
  });
});
