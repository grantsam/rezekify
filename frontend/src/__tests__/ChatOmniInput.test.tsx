import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ChatOmniInput, getModelOptionKey } from '../components/ChatOmniInput';
import * as imageCompression from '../utils/imageCompression';

describe('ChatOmniInput Component', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('submits text when Enter is pressed without Shift', () => {
    const handleSubmit = vi.fn();
    render(<ChatOmniInput onSubmit={handleSubmit} onVoiceSubmit={vi.fn()} />);
    const textarea = screen.getByPlaceholderText(/tanya atau catat keuangan/i);
    fireEvent.change(textarea, { target: { value: 'makan siang 30rb' } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });
    expect(handleSubmit).toHaveBeenCalledWith('makan siang 30rb', null);
  });

  it('does not submit on Shift+Enter and permits newline', () => {
    const handleSubmit = vi.fn();
    render(<ChatOmniInput onSubmit={handleSubmit} onVoiceSubmit={vi.fn()} />);
    const textarea = screen.getByPlaceholderText(/tanya atau catat keuangan/i);
    fireEvent.change(textarea, { target: { value: 'makan siang' } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true });
    expect(handleSubmit).not.toHaveBeenCalled();
  });

  it('submits on send button click', () => {
    const handleSubmit = vi.fn();
    render(<ChatOmniInput onSubmit={handleSubmit} onVoiceSubmit={vi.fn()} />);
    const textarea = screen.getByPlaceholderText(/tanya atau catat keuangan/i);
    fireEvent.change(textarea, { target: { value: 'beli kopi 25rb' } });
    const sendBtn = screen.getByRole('button', { name: /kirim pesan/i });
    fireEvent.click(sendBtn);
    expect(handleSubmit).toHaveBeenCalledWith('beli kopi 25rb', null);
  });

  it('disables send button when input is empty and no file attached', () => {
    render(<ChatOmniInput onSubmit={vi.fn()} onVoiceSubmit={vi.fn()} />);
    const sendBtn = screen.getByRole('button', { name: /kirim pesan/i });
    expect(sendBtn).toBeDisabled();
  });

  it('handles image file selection and allows removing file', async () => {
    const handleSubmit = vi.fn();
    render(<ChatOmniInput onSubmit={handleSubmit} onVoiceSubmit={vi.fn()} />);
    const file = new File(['fake-img'], 'struk.jpg', { type: 'image/jpeg' });
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;

    fireEvent.change(fileInput, { target: { files: [file] } });
    await waitFor(() => {
      expect(screen.getByText('struk.jpg')).toBeInTheDocument();
    });

    const removeBtn = screen.getByRole('button', { name: /hapus lampiran/i });
    fireEvent.click(removeBtn);
    expect(screen.queryByText('struk.jpg')).not.toBeInTheDocument();
  });

  it('handles drag and drop of image file', async () => {
    render(<ChatOmniInput onSubmit={vi.fn()} onVoiceSubmit={vi.fn()} />);
    const file = new File(['fake-img-drop'], 'nota.png', { type: 'image/png' });
    const dropZone = screen.getByTestId('chat-omni-input-container');

    fireEvent.dragOver(dropZone);
    fireEvent.drop(dropZone, {
      dataTransfer: {
        files: [file],
      },
    });

    await waitFor(() => {
      expect(screen.getByText('nota.png')).toBeInTheDocument();
    });
  });

  it('prefills textarea when initialPrompt prop is provided', () => {
    render(
      <ChatOmniInput
        onSubmit={vi.fn()}
        onVoiceSubmit={vi.fn()}
        initialPrompt="Berapa sisa jatah aman hari ini?"
      />
    );
    const textarea = screen.getByPlaceholderText(/tanya atau catat keuangan/i) as HTMLTextAreaElement;
    expect(textarea.value).toBe('Berapa sisa jatah aman hari ini?');
  });

  it('keeps textarea typable while loading, holds resend, and shows sending status', () => {
    const handleSubmit = vi.fn();
    render(<ChatOmniInput onSubmit={handleSubmit} onVoiceSubmit={vi.fn()} isLoading={true} />);
    const textarea = screen.getByPlaceholderText(/tanya atau catat keuangan/i) as HTMLTextAreaElement;
    expect(textarea).not.toBeDisabled();
    fireEvent.change(textarea, { target: { value: 'draft berikutnya' } });
    expect(textarea.value).toBe('draft berikutnya');
    // Enter saat menunggu tidak mengantre/mengirim ganda; draft tetap utuh.
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });
    expect(handleSubmit).not.toHaveBeenCalled();
    expect(textarea.value).toBe('draft berikutnya');
    expect(screen.getByRole('button', { name: /kirim pesan/i })).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent(/mengirim/i);
  });

  it('clears draft immediately on Enter and never clobbers the next draft on failure', async () => {
    let resolveSubmit: (value: boolean) => void = () => {};
    const handleSubmit = vi.fn(
      () => new Promise<boolean>((resolve) => { resolveSubmit = resolve; })
    );
    const { rerender } = render(
      <ChatOmniInput onSubmit={handleSubmit} onVoiceSubmit={vi.fn()} initialPrompt="makan 30rb" />
    );
    const textarea = screen.getByPlaceholderText(/tanya atau catat keuangan/i) as HTMLTextAreaElement;
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });
    expect(handleSubmit).toHaveBeenCalledWith('makan 30rb', null);
    expect(textarea.value).toBe('');
    fireEvent.change(textarea, { target: { value: 'kopi 25rb' } });
    // Parent mengosongkan initialPrompt setelah sukses/gagal; draft baru tidak boleh terhapus.
    rerender(<ChatOmniInput onSubmit={handleSubmit} onVoiceSubmit={vi.fn()} initialPrompt="" />);
    expect(textarea.value).toBe('kopi 25rb');
    resolveSubmit(false);
    await waitFor(() => expect(textarea.value).toBe('kopi 25rb'));
  });

  it('restores the submitted draft on failure when no new draft was typed', async () => {
    const handleSubmit = vi.fn().mockResolvedValue(false);
    render(<ChatOmniInput onSubmit={handleSubmit} onVoiceSubmit={vi.fn()} />);
    const textarea = screen.getByPlaceholderText(/tanya atau catat keuangan/i) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'makan 30rb' } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });
    expect(textarea.value).toBe('');
    await waitFor(() => expect(textarea.value).toBe('makan 30rb'));
  });

  it('handles voice recording start, cancel, and stop flow', async () => {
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
      mimeType = 'audio/webm';
      start() {
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
        if (this.ondataavailable) {
          this.ondataavailable({ data: new Blob(['voice-bytes'], { type: 'audio/webm' }) });
        }
        if (this.onstop) this.onstop();
      }
      static isTypeSupported = vi.fn().mockReturnValue(true);
    }
    (window as any).MediaRecorder = MockMediaRecorder;

    render(<ChatOmniInput onSubmit={vi.fn()} onVoiceSubmit={handleVoiceSubmit} />);

    const micBtn = screen.getByRole('button', { name: /rekam pesan suara/i });
    fireEvent.click(micBtn);

    await waitFor(() => {
      expect(screen.getByRole('region', { name: /perekaman suara aktif/i })).toBeInTheDocument();
      expect(screen.getByText(/00:00 \/ 01:00/)).toBeInTheDocument();
    });

    const stopBtn = screen.getByRole('button', { name: /selesai dan kirim pesan suara/i });
    fireEvent.click(stopBtn);

    await waitFor(() => {
      expect(handleVoiceSubmit).toHaveBeenCalled();
    });
    expect(mockTrack.stop).toHaveBeenCalled();
  });

  it('shows dismissible inline error when unsupported file type is selected', () => {
    render(<ChatOmniInput onSubmit={vi.fn()} onVoiceSubmit={vi.fn()} />);
    const file = new File(['pdf-bytes'], 'dokumen.pdf', { type: 'application/pdf' });
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;

    fireEvent.change(fileInput, { target: { files: [file] } });

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(
      'Format file belum didukung. Gunakan gambar JPEG, PNG, atau WebP.'
    );
    expect(screen.queryByText('dokumen.pdf')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /tutup pesan kesalahan/i }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows inline error when selected image exceeds 4.5 MB', async () => {
    const oversizedBytes = new Uint8Array(4_600_000);
    const largeFile = new File([oversizedBytes], 'struk-besar.jpg', { type: 'image/jpeg' });
    vi.spyOn(imageCompression, 'compressImage').mockResolvedValueOnce(largeFile);

    render(<ChatOmniInput onSubmit={vi.fn()} onVoiceSubmit={vi.fn()} />);
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;

    fireEvent.change(fileInput, { target: { files: [largeFile] } });

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Ukuran file melebihi batas maksimal 4,5 MB. Gunakan file yang lebih kecil.'
      );
    });
    expect(screen.queryByText('struk-besar.jpg')).not.toBeInTheDocument();
  });

  it('shows inline error when voice recording exceeds 4.5 MB', async () => {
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

    render(<ChatOmniInput onSubmit={vi.fn()} onVoiceSubmit={handleVoiceSubmit} />);

    fireEvent.click(screen.getByRole('button', { name: /rekam pesan suara/i }));
    await waitFor(() => {
      expect(screen.getByRole('region', { name: /perekaman suara aktif/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /selesai dan kirim pesan suara/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Ukuran file melebihi batas maksimal 4,5 MB. Gunakan file yang lebih kecil.'
      );
    });
    expect(handleVoiceSubmit).not.toHaveBeenCalled();
  });

  it('shows inline error when microphone permission is denied or mediaDevices is unavailable', async () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        getUserMedia: vi.fn().mockRejectedValue(new DOMException('Permission denied', 'NotAllowedError')),
      },
      writable: true,
      configurable: true,
    });

    render(<ChatOmniInput onSubmit={vi.fn()} onVoiceSubmit={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /rekam pesan suara/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Akses mikrofon ditolak atau tidak tersedia. Izinkan mikrofon di pengaturan browser lalu coba lagi.'
      );
    });
  });

  it('surfaces media constraint hint and preserves draft text and file when onSubmit rejects', async () => {
    const handleSubmit = vi.fn().mockRejectedValue(new Error('Network down'));
    render(<ChatOmniInput onSubmit={handleSubmit} onVoiceSubmit={vi.fn()} />);

    expect(
      screen.getByText('Maks. 4,5 MB · JPEG/PNG/WebP · Suara maks. 60 dtk')
    ).toBeInTheDocument();

    const file = new File(['img-bytes'], 'struk-gagal.jpg', { type: 'image/jpeg' });
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [file] } });

    const textarea = screen.getByPlaceholderText(/tanya atau catat keuangan/i) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'makan malam 45rb' } });

    const sendBtn = screen.getByRole('button', { name: /kirim pesan/i });
    expect(sendBtn).toHaveClass('min-w-[38px]', 'min-h-[38px]');
    expect(screen.getByRole('button', { name: /unggah struk atau gambar/i })).toHaveClass(
      'min-w-[38px]',
      'min-h-[38px]'
    );
    expect(screen.getByRole('button', { name: /rekam pesan suara/i })).toHaveClass(
      'min-w-[38px]',
      'min-h-[38px]'
    );

    fireEvent.click(sendBtn);

    await waitFor(() => {
      expect(handleSubmit).toHaveBeenCalledWith('makan malam 45rb', expect.any(File));
    });
    expect(textarea.value).toBe('makan malam 45rb');
    expect(screen.getByText('struk-gagal.jpg')).toBeInTheDocument();
  });

  it('clears pendingAudio when user selects a receipt image so stale audio does not reappear', async () => {
    const handleSubmit = vi.fn().mockResolvedValue(true);
    const handleVoiceSubmit = vi.fn().mockRejectedValueOnce(new Error('Voice upload failed'));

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
      mimeType = 'audio/webm';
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

    render(<ChatOmniInput onSubmit={handleSubmit} onVoiceSubmit={handleVoiceSubmit} />);

    // Record audio and fail upload so pendingAudio appears
    fireEvent.click(screen.getByRole('button', { name: /rekam pesan suara/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /selesai dan kirim pesan suara/i })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /selesai dan kirim pesan suara/i }));

    await waitFor(() => {
      expect(screen.getByText('Rekaman suara siap dikirim ulang')).toBeInTheDocument();
    });

    // Selecting an image clears pendingAudio
    const file = new File(['img-bytes'], 'struk-baru.jpg', { type: 'image/jpeg' });
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByText('struk-baru.jpg')).toBeInTheDocument();
    });
    expect(screen.queryByText('Rekaman suara siap dikirim ulang')).not.toBeInTheDocument();

    // After sending the image, stale audio does not reappear
    fireEvent.click(screen.getByRole('button', { name: /kirim pesan/i }));
    await waitFor(() => {
      expect(handleSubmit).toHaveBeenCalledWith('', expect.any(File));
    });
    expect(screen.queryByText('Rekaman suara siap dikirim ulang')).not.toBeInTheDocument();
  });

  it('builds unique keys for Auto, specific shared_model_id, legacy fallback, and BYOK models', () => {
    expect(
      getModelOptionKey({
        source: 'SYSTEM',
        profile_id: null,
        shared_model_id: null,
        profile_name: 'Model Bawaan Platform',
        model: 'auto',
        label: 'Model Bawaan Platform: Auto (Rotasi Otomatis)',
      })
    ).toBe('SYSTEM:__auto__');

    expect(
      getModelOptionKey({
        source: 'SYSTEM',
        profile_id: null,
        shared_model_id: 'shared-123',
        profile_name: 'Gemini Utama',
        model: 'gemini-2.5-flash',
        label: 'Gemini Utama · Gemini 2.5 Flash',
      })
    ).toBe('SYSTEM:shared-123');

    expect(
      getModelOptionKey({
        source: 'SYSTEM',
        profile_id: null,
        profile_name: 'Model Bawaan Platform',
        model: 'gemini-2.5-flash',
        label: 'Model Bawaan Platform (Gemini 2.5 Flash)',
      })
    ).toBe('SYSTEM:__auto__');

    expect(
      getModelOptionKey({
        source: 'CUSTOM',
        profile_id: 'prof-1',
        profile_name: 'OpenAI',
        model: 'gpt-4o-mini',
        label: 'OpenAI · gpt-4o-mini',
      })
    ).toBe('CUSTOM:prof-1:gpt-4o-mini');

    expect(
      getModelOptionKey({
        source: 'SYSTEM',
        profile_id: null,
        shared_model_id: null,
        profile_name: 'Muse',
        model: 'muse',
        label: 'Muse (Agen Pameran)',
        capabilities: ['text', 'vision', 'audio'],
      })
    ).toBe('SYSTEM:muse');
  });
});
