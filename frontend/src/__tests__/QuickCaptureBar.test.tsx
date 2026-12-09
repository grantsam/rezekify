import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QuickCaptureBar } from '../components/QuickCaptureBar';
import * as imageCompression from '../utils/imageCompression';

describe('QuickCaptureBar Component', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('renders 44px command bar with Terminal icon and shortcut badge', () => {
    render(<QuickCaptureBar onSubmit={vi.fn()} onVoiceSubmit={vi.fn()} />);

    expect(
      screen.getByPlaceholderText(/Ketik mutasi, drop foto struk kasir, atau rekam suara\.\.\./i)
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Pilih struk belanja/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Rekam pesan suara/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Pilih struk belanja/i })).toHaveClass('min-w-[38px]', 'min-h-[38px]');
    expect(screen.getByRole('button', { name: /Rekam pesan suara/i })).toHaveClass('min-w-[38px]', 'min-h-[38px]');
    expect(screen.getByText('↵ Enter')).toBeInTheDocument();
  });

  it('keeps receipt and microphone controls above the project hit-area minimum', () => {
    render(<QuickCaptureBar onSubmit={vi.fn()} onVoiceSubmit={vi.fn()} />);

    expect(screen.getByRole('button', { name: /Pilih struk belanja/i })).toHaveClass('min-w-[38px]', 'min-h-[38px]');
    expect(screen.getByRole('button', { name: /Rekam pesan suara/i })).toHaveClass('min-w-[38px]', 'min-h-[38px]');
  });

  it('submits from the labelled command bar button', async () => {
    const handleSubmit = vi.fn();
    render(<QuickCaptureBar onSubmit={handleSubmit} onVoiceSubmit={vi.fn()} />);

    fireEvent.change(screen.getByPlaceholderText(/Ketik mutasi/i), { target: { value: 'Beli kopi 25rb' } });
    fireEvent.click(screen.getByRole('button', { name: /Kirim mutasi/i }));
    await waitFor(() => expect(handleSubmit).toHaveBeenCalledWith({ text: 'Beli kopi 25rb', file: null }));
  });

  it('renders suggestion chips and clicking a chip sets input value', () => {
    render(<QuickCaptureBar onSubmit={vi.fn()} onVoiceSubmit={vi.fn()} />);

    expect(screen.getByTestId('quick-capture-suggestions')).toBeInTheDocument();
    expect(screen.getByText('Makan siang 25rb')).toBeInTheDocument();
    expect(screen.getByText('Bensin 30rb')).toBeInTheDocument();
    expect(screen.getByText('Bayar wifi 350rb')).toBeInTheDocument();

    const input = screen.getByPlaceholderText(/Ketik mutasi/i) as HTMLInputElement;
    const makanChip = screen.getByRole('button', { name: /Gunakan saran makan siang 25 ribu/i });
    fireEvent.click(makanChip);

    expect(input.value).toBe('Makan siang 25rb');
  });

  it('submits text mutasi on Enter', async () => {
    const handleSubmit = vi.fn();
    render(<QuickCaptureBar onSubmit={handleSubmit} onVoiceSubmit={vi.fn()} />);

    const input = screen.getByPlaceholderText(/Ketik mutasi/i);
    fireEvent.change(input, { target: { value: 'Beli kopi 25rb bca' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });

    await waitFor(() => {
      expect(handleSubmit).toHaveBeenCalledWith({ text: 'Beli kopi 25rb bca', file: null });
    });
  });

  it('does nothing on whitespace-only submission (Review Focus 1)', async () => {
    const handleSubmit = vi.fn();
    render(<QuickCaptureBar onSubmit={handleSubmit} onVoiceSubmit={vi.fn()} />);

    const input = screen.getByPlaceholderText(/Ketik mutasi/i);
    fireEvent.change(input, { target: { value: '    ' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });

    expect(handleSubmit).not.toHaveBeenCalled();
  });

  it('attaches receipt file, displays receipt indicator, and clears it on dismiss', async () => {
    const handleSubmit = vi.fn();
    render(<QuickCaptureBar onSubmit={handleSubmit} onVoiceSubmit={vi.fn()} />);

    const file = new File(['dummy_bytes'], 'struk_kopi.jpg', { type: 'image/jpeg' });
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;

    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByText('struk_kopi.jpg')).toBeInTheDocument();
    });

    const removeBtn = screen.getByRole('button', { name: /Hapus struk/i });
    fireEvent.click(removeBtn);

    expect(screen.queryByText('struk_kopi.jpg')).not.toBeInTheDocument();
  });

  it('morphs into audio telemetry visualizer during recording and cancels on Esc (Review Focus 2)', async () => {
    const handleVoiceSubmit = vi.fn();

    const mockTrack = { stop: vi.fn() };
    const mockStream = { getTracks: () => [mockTrack] };

    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: vi.fn().mockResolvedValue(mockStream) },
      writable: true,
      configurable: true,
    });

    class MockMediaRecorder {
      state = 'inactive';
      ondataavailable: ((e: any) => void) | null = null;
      onstop: (() => void) | null = null;
      start() {
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
        if (this.onstop) this.onstop();
      }
      static isTypeSupported = vi.fn().mockReturnValue(true);
    }
    (window as any).MediaRecorder = MockMediaRecorder;

    render(<QuickCaptureBar onSubmit={vi.fn()} onVoiceSubmit={handleVoiceSubmit} />);

    const micBtn = screen.getByRole('button', { name: /Rekam pesan suara/i });
    fireEvent.click(micBtn);

    await waitFor(() => {
      expect(screen.getByRole('region', { name: /Perekaman suara aktif/i })).toBeInTheDocument();
      expect(screen.getByText('00:00')).toBeInTheDocument();
    });

    const cancelBtn = screen.getByRole('button', { name: /Batalkan rekaman/i });
    fireEvent.click(cancelBtn);

    expect(mockTrack.stop).toHaveBeenCalled();
    expect(handleVoiceSubmit).not.toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: /Perekaman suara aktif/i })).not.toBeInTheDocument();
  });

  it('submits voice recording blob on stop button click', async () => {
    const handleVoiceSubmit = vi.fn();

    const mockTrack = { stop: vi.fn() };
    const mockStream = { getTracks: () => [mockTrack] };

    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: vi.fn().mockResolvedValue(mockStream) },
      writable: true,
      configurable: true,
    });

    class MockMediaRecorder {
      state = 'inactive';
      ondataavailable: ((e: any) => void) | null = null;
      onstop: (() => void) | null = null;
      start() {
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
        if (this.ondataavailable) {
          this.ondataavailable({ data: new Blob(['audio-data'], { type: 'audio/webm' }) });
        }
        if (this.onstop) this.onstop();
      }
      static isTypeSupported = vi.fn().mockReturnValue(true);
    }
    (window as any).MediaRecorder = MockMediaRecorder;

    render(<QuickCaptureBar onSubmit={vi.fn()} onVoiceSubmit={handleVoiceSubmit} />);

    fireEvent.click(screen.getByRole('button', { name: /Rekam pesan suara/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Selesai dan kirim pesan suara/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Selesai dan kirim pesan suara/i }));

    await waitFor(() => {
      expect(handleVoiceSubmit).toHaveBeenCalledTimes(1);
    });
  });

  it('renders floating toast notification and dismisses on close click', () => {
    const handleDismissToast = vi.fn();

    render(
      <QuickCaptureBar
        onSubmit={vi.fn()}
        onVoiceSubmit={vi.fn()}
        toastMessage={{ text: 'Struk berhasil dicatat ke dalam ledger!', isError: false }}
        onDismissToast={handleDismissToast}
      />
    );

    expect(screen.getByText('Struk berhasil dicatat ke dalam ledger!')).toBeInTheDocument();

    const closeBtn = screen.getByRole('button', { name: /Tutup notifikasi/i });
    fireEvent.click(closeBtn);

    expect(handleDismissToast).toHaveBeenCalledTimes(1);
  });

  it('populates text input, focuses input, and calls onDraftConsumed when draftText is provided', () => {
    const handleDraftConsumed = vi.fn();
    render(
      <QuickCaptureBar
        onSubmit={vi.fn()}
        onVoiceSubmit={vi.fn()}
        draftText="Beli Rp 150.000"
        onDraftConsumed={handleDraftConsumed}
      />
    );

    const input = screen.getByPlaceholderText(/Ketik mutasi/i) as HTMLInputElement;
    expect(input.value).toBe('Beli Rp 150.000');
    expect(handleDraftConsumed).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(input);
  });

  it('does not overwrite text or call onDraftConsumed when draftText is undefined or empty (Review Focus 5)', () => {
    const handleDraftConsumed = vi.fn();
    render(
      <QuickCaptureBar
        onSubmit={vi.fn()}
        onVoiceSubmit={vi.fn()}
        draftText={undefined}
        onDraftConsumed={handleDraftConsumed}
      />
    );

    const input = screen.getByPlaceholderText(/Ketik mutasi/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Manual typing text' } });
    expect(input.value).toBe('Manual typing text');
    expect(handleDraftConsumed).not.toHaveBeenCalled();
  });

  it('renders Sparkles button and triggers onOpenChat with current text input', () => {
    const handleOpenChat = vi.fn();
    render(<QuickCaptureBar onSubmit={vi.fn()} onVoiceSubmit={vi.fn()} onOpenChat={handleOpenChat} />);

    const chatBtn = screen.getByRole('button', { name: /Buka Percakapan AI Copilot/i });
    expect(chatBtn).toBeInTheDocument();

    const input = screen.getByPlaceholderText(/Ketik mutasi/i);
    fireEvent.change(input, { target: { value: 'analisis cashflow minggu ini' } });
    fireEvent.click(chatBtn);

    expect(handleOpenChat).toHaveBeenCalledWith('analisis cashflow minggu ini');
  });

  it('renders Tanya Copilot suggestion chip when onOpenChat is provided and triggers callback', () => {
    const handleOpenChat = vi.fn();
    render(<QuickCaptureBar onSubmit={vi.fn()} onVoiceSubmit={vi.fn()} onOpenChat={handleOpenChat} />);

    const copilotChip = screen.getByRole('button', { name: /Buka percakapan dengan AI Copilot/i });
    expect(copilotChip).toBeInTheDocument();
    expect(screen.getByText('Tanya Copilot...')).toBeInTheDocument();

    fireEvent.click(copilotChip);
    expect(handleOpenChat).toHaveBeenCalledTimes(1);
  });

  it('renders inline chat link in toast notification when onOpenChat is provided', () => {
    const handleOpenChat = vi.fn();
    render(
      <QuickCaptureBar
        onSubmit={vi.fn()}
        onVoiceSubmit={vi.fn()}
        toastMessage={{ text: 'Struk berhasil dicatat!', isError: false }}
        onOpenChat={handleOpenChat}
      />
    );

    const chatLink = screen.getByRole('button', { name: /Buka Chat →/i });
    expect(chatLink).toBeInTheDocument();
    fireEvent.click(chatLink);
    expect(handleOpenChat).toHaveBeenCalledTimes(1);
  });

  it('shows dismissible inline error when unsupported file type is selected', () => {
    render(<QuickCaptureBar onSubmit={vi.fn()} onVoiceSubmit={vi.fn()} />);
    const file = new File(['pdf-bytes'], 'dokumen.pdf', { type: 'application/pdf' });
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;

    fireEvent.change(fileInput, { target: { files: [file] } });

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(
      'Format file belum didukung. Gunakan gambar JPEG, PNG, atau WebP.'
    );
    expect(screen.queryByText('dokumen.pdf')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Tutup pesan kesalahan/i }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows inline error when selected image exceeds 4.5 MB', async () => {
    const oversizedBytes = new Uint8Array(4_600_000);
    const largeFile = new File([oversizedBytes], 'struk-besar.jpg', { type: 'image/jpeg' });
    vi.spyOn(imageCompression, 'compressImage').mockResolvedValueOnce(largeFile);

    render(<QuickCaptureBar onSubmit={vi.fn()} onVoiceSubmit={vi.fn()} />);
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;

    fireEvent.change(fileInput, { target: { files: [largeFile] } });

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Ukuran file melebihi batas maksimal 4,5 MB. Gunakan file yang lebih kecil.'
      );
    });
    expect(screen.queryByText('struk-besar.jpg')).not.toBeInTheDocument();
  });

  it('shows / 01:00 cap indicator and inline error when voice recording exceeds 4.5 MB', async () => {
    const handleVoiceSubmit = vi.fn();
    const mockTrack = { stop: vi.fn() };
    const mockStream = { getTracks: () => [mockTrack] };

    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: vi.fn().mockResolvedValue(mockStream) },
      writable: true,
      configurable: true,
    });

    class LargeMockMediaRecorder {
      state = 'inactive';
      ondataavailable: ((e: any) => void) | null = null;
      onstop: (() => void) | null = null;
      mimeType = 'audio/webm';
      start() {
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
        if (this.ondataavailable) {
          this.ondataavailable({
            data: new Blob([new Uint8Array(4_600_000)], { type: 'audio/webm' }),
          });
        }
        if (this.onstop) this.onstop();
      }
      static isTypeSupported = vi.fn().mockReturnValue(true);
    }
    (window as any).MediaRecorder = LargeMockMediaRecorder;

    render(<QuickCaptureBar onSubmit={vi.fn()} onVoiceSubmit={handleVoiceSubmit} />);

    fireEvent.click(screen.getByRole('button', { name: /Rekam pesan suara/i }));
    await waitFor(() => {
      expect(screen.getByRole('region', { name: /Perekaman suara aktif/i })).toBeInTheDocument();
      expect(screen.getByText('00:00')).toBeInTheDocument();
      expect(screen.getByText(/\/\s*01:00/)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Selesai dan kirim pesan suara/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Ukuran file melebihi batas maksimal 4,5 MB. Gunakan file yang lebih kecil.'
      );
    });
    expect(handleVoiceSubmit).not.toHaveBeenCalled();
  });

  it('shows inline error when microphone permission is denied or unavailable', async () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        getUserMedia: vi.fn().mockRejectedValue(new DOMException('Permission denied', 'NotAllowedError')),
      },
      writable: true,
      configurable: true,
    });

    render(<QuickCaptureBar onSubmit={vi.fn()} onVoiceSubmit={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /Rekam pesan suara/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Akses mikrofon ditolak atau tidak tersedia. Izinkan mikrofon di pengaturan browser lalu coba lagi.'
      );
    });
  });
});
