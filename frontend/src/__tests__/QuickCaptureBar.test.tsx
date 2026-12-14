import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QuickCaptureBar } from '../components/QuickCaptureBar';
import * as imageCompression from '../utils/imageCompression';

describe('QuickCaptureBar Component', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('renders 44px command bar with Terminal icon and shortcut badge', () => {
    render(<QuickCaptureBar onSubmit={vi.fn()} />);

    expect(
      screen.getByPlaceholderText(/Ketik mutasi, tempel foto struk kasir, atau dikte suara\.\.\./i)
    ).toBeInTheDocument();
    expect(screen.getByText(/Maks\. 4,5 MB · JPEG\/PNG\/WebP · Dikte suara maks\. 60 dtk/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Ambil foto/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Mulai dikte suara/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Ambil foto/i })).toHaveClass('min-w-[38px]', 'min-h-[38px]');
    expect(screen.getByRole('button', { name: /Mulai dikte suara/i })).toHaveClass('min-w-[38px]', 'min-h-[38px]');
    expect(screen.getByText('↵ Enter')).toBeInTheDocument();
  });

  it('keeps receipt and microphone controls above the project hit-area minimum', () => {
    render(<QuickCaptureBar onSubmit={vi.fn()} />);

    expect(screen.getByRole('button', { name: /Ambil foto/i })).toHaveClass('min-w-[38px]', 'min-h-[38px]');
    expect(screen.getByRole('button', { name: /Mulai dikte suara/i })).toHaveClass('min-w-[38px]', 'min-h-[38px]');
  });

  it('submits from the labelled command bar button', async () => {
    const handleSubmit = vi.fn();
    render(<QuickCaptureBar onSubmit={handleSubmit} />);

    fireEvent.change(screen.getByPlaceholderText(/Ketik mutasi/i), { target: { value: 'Beli kopi 25rb' } });
    fireEvent.click(screen.getByRole('button', { name: /Kirim mutasi/i }));
    await waitFor(() => expect(handleSubmit).toHaveBeenCalledWith({ text: 'Beli kopi 25rb', file: null }));
  });

  it('renders suggestion chips and clicking a chip sets input value', () => {
    render(<QuickCaptureBar onSubmit={vi.fn()} />);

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
    render(<QuickCaptureBar onSubmit={handleSubmit} />);

    const input = screen.getByPlaceholderText(/Ketik mutasi/i);
    fireEvent.change(input, { target: { value: 'Beli kopi 25rb bca' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });

    await waitFor(() => {
      expect(handleSubmit).toHaveBeenCalledWith({ text: 'Beli kopi 25rb bca', file: null });
    });
  });

  it('does nothing on whitespace-only submission (Review Focus 1)', async () => {
    const handleSubmit = vi.fn();
    render(<QuickCaptureBar onSubmit={handleSubmit} />);

    const input = screen.getByPlaceholderText(/Ketik mutasi/i);
    fireEvent.change(input, { target: { value: '    ' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });

    expect(handleSubmit).not.toHaveBeenCalled();
  });

  it('attaches receipt file, displays receipt indicator, and clears it on dismiss', async () => {
    const handleSubmit = vi.fn();
    render(<QuickCaptureBar onSubmit={handleSubmit} />);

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


  it('opens the rear camera directly and keeps gallery as a separate no-capture input', async () => {
    const handleSubmit = vi.fn();
    const compressed = new File(['compressed'], 'struk-kamera.jpg', { type: 'image/jpeg' });
    const compressSpy = vi.spyOn(imageCompression, 'compressImage').mockResolvedValue(compressed);
    render(<QuickCaptureBar onSubmit={handleSubmit} />);

    const cameraInput = screen.getByTestId('receipt-camera-input') as HTMLInputElement;
    const galleryInput = screen.getByTestId('receipt-gallery-input') as HTMLInputElement;
    expect(cameraInput).toHaveAttribute('accept', 'image/*');
    expect(cameraInput).toHaveAttribute('capture', 'environment');
    expect(galleryInput).toHaveAttribute('accept', 'image/jpeg,image/png,image/webp');
    expect(galleryInput).not.toHaveAttribute('capture');

    const clickedInputs: string[] = [];
    const clickSpy = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
      clickedInputs.push(this.dataset.testid || '');
    });
    fireEvent.click(screen.getByRole('button', { name: /ambil foto/i }));
    fireEvent.click(screen.getByRole('button', { name: /pilih dari galeri/i }));
    expect(clickedInputs).toEqual(['receipt-camera-input', 'receipt-gallery-input']);
    clickSpy.mockRestore();

    const cameraFile = new File(['camera-bytes'], 'IMG_0001.jpg', { type: 'image/jpeg' });
    fireEvent.change(cameraInput, { target: { files: [cameraFile] } });
    await waitFor(() => expect(screen.getByText('struk-kamera.jpg')).toBeInTheDocument());
    expect(compressSpy).toHaveBeenCalledWith(cameraFile);

    const input = screen.getByPlaceholderText(/Ketik mutasi/i);
    fireEvent.change(input, { target: { value: 'catat struk ini' } });
    fireEvent(cameraInput, new Event('cancel'));
    expect(screen.getByText('struk-kamera.jpg')).toBeInTheDocument();
    expect(input).toHaveValue('catat struk ini');

    fireEvent.click(screen.getByRole('button', { name: /Kirim mutasi/i }));
    await waitFor(() =>
      expect(handleSubmit).toHaveBeenCalledWith({ text: 'catat struk ini', file: compressed })
    );
  });

  it('renders floating toast notification and dismisses on close click', () => {
    const handleDismissToast = vi.fn();

    render(
      <QuickCaptureBar
        onSubmit={vi.fn()}
       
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
       
        draftText={undefined}
        onDraftConsumed={handleDraftConsumed}
      />
    );

    const input = screen.getByPlaceholderText(/Ketik mutasi/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Manual typing text' } });
    expect(input.value).toBe('Manual typing text');
    expect(handleDraftConsumed).not.toHaveBeenCalled();
  });

  it('preserves text and attached receipt when onSubmit rejects so user can retry', async () => {
    const handleSubmit = vi.fn().mockRejectedValueOnce(new Error('Network error'));
    render(<QuickCaptureBar onSubmit={handleSubmit} />);

    const input = screen.getByPlaceholderText(/Ketik mutasi/i) as HTMLInputElement;
    const file = new File(['dummy_bytes'], 'struk_kopi.jpg', { type: 'image/jpeg' });
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;

    fireEvent.change(input, { target: { value: 'Kopi 25rb' } });
    fireEvent.change(fileInput, { target: { files: [file] } });
    await waitFor(() => {
      expect(screen.getByText('struk_kopi.jpg')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Kirim mutasi/i }));
    await waitFor(() => expect(handleSubmit).toHaveBeenCalledTimes(1));

    expect(input.value).toBe('Kopi 25rb');
    expect(screen.getByText('struk_kopi.jpg')).toBeInTheDocument();
  });

  it('renders Sparkles button and triggers onOpenChat with current text input', () => {
    const handleOpenChat = vi.fn();
    render(<QuickCaptureBar onSubmit={vi.fn()} onOpenChat={handleOpenChat} />);

    const chatBtn = screen.getByRole('button', { name: /Buka Percakapan Asisten AI/i });
    expect(chatBtn).toBeInTheDocument();

    const input = screen.getByPlaceholderText(/Ketik mutasi/i);
    fireEvent.change(input, { target: { value: 'analisis cashflow minggu ini' } });
    fireEvent.click(chatBtn);

    expect(handleOpenChat).toHaveBeenCalledWith('analisis cashflow minggu ini');
  });

  it('renders Tanya Asisten AI suggestion chip when onOpenChat is provided and triggers callback', () => {
    const handleOpenChat = vi.fn();
    render(<QuickCaptureBar onSubmit={vi.fn()} onOpenChat={handleOpenChat} />);

    const assistantChip = screen.getByRole('button', { name: /Buka percakapan dengan Asisten AI/i });
    expect(assistantChip).toBeInTheDocument();
    expect(screen.getByText('Tanya Asisten AI...')).toBeInTheDocument();

    fireEvent.click(assistantChip);
    expect(handleOpenChat).toHaveBeenCalledTimes(1);
  });

  it('renders inline chat link in toast notification when onOpenChat is provided', () => {
    const handleOpenChat = vi.fn();
    render(
      <QuickCaptureBar
        onSubmit={vi.fn()}
       
        toastMessage={{ text: 'Struk berhasil dicatat!', isError: false }}
        onOpenChat={handleOpenChat}
      />
    );

    expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite');
    const chatLink = screen.getByRole('button', { name: /Buka Asisten AI/i });
    expect(chatLink).toBeInTheDocument();
    expect(chatLink).toHaveClass('min-h-[38px]', 'inline-flex', 'items-center');
    fireEvent.click(chatLink);
    expect(handleOpenChat).toHaveBeenCalledTimes(1);
  });

  it('shows dismissible inline error when unsupported file type is selected', () => {
    render(<QuickCaptureBar onSubmit={vi.fn()} />);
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

    render(<QuickCaptureBar onSubmit={vi.fn()} />);
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;

    fireEvent.change(fileInput, { target: { files: [largeFile] } });

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Ukuran file melebihi batas maksimal 4,5 MB. Gunakan file yang lebih kecil.'
      );
    });
    expect(screen.queryByText('struk-besar.jpg')).not.toBeInTheDocument();
  });

  it('keeps input typable while loading, holds resend, and shows sending status', () => {
    const handleSubmit = vi.fn();
    render(<QuickCaptureBar onSubmit={handleSubmit} isLoading={true} />);
    const input = screen.getByPlaceholderText(/Ketik mutasi/i) as HTMLInputElement;
    expect(input).not.toBeDisabled();
    fireEvent.change(input, { target: { value: 'draft berikutnya' } });
    expect(input.value).toBe('draft berikutnya');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(handleSubmit).not.toHaveBeenCalled();
    expect(input.value).toBe('draft berikutnya');
    expect(screen.getByRole('button', { name: /Kirim mutasi/i })).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent(/mengirim/i);
  });

  it('clears draft immediately on Enter and never clobbers the next draft on failure', async () => {
    let resolveSubmit: (value: boolean) => void = () => {};
    const handleSubmit = vi.fn(
      () => new Promise<boolean>((resolve) => { resolveSubmit = resolve; })
    );
    render(<QuickCaptureBar onSubmit={handleSubmit} />);
    const input = screen.getByPlaceholderText(/Ketik mutasi/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'makan 30rb' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(handleSubmit).toHaveBeenCalledWith({ text: 'makan 30rb', file: null });
    expect(input.value).toBe('');
    fireEvent.change(input, { target: { value: 'kopi 25rb' } });
    resolveSubmit(false);
    await waitFor(() => expect(input.value).toBe('kopi 25rb'));
  });
});
