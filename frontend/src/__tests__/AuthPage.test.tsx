import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AuthPage } from '../pages/AuthPage';
import * as AuthContextModule from '../context/AuthContext';
import * as apiClient from '../services/apiClient';

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="location-probe">{location.pathname + location.search}</span>;
}

describe('AuthPage Component', () => {
  const mockLogin = vi.fn();
  const mockRegister = vi.fn();
  const mockLogout = vi.fn();
  const mockForgotPassword = vi.fn();
  const mockResetPassword = vi.fn();
  const mockCompleteOAuthLogin = vi.fn();

  const renderAuthPage = (initialEntries: string[] = ['/login']) =>
    render(
      <MemoryRouter initialEntries={initialEntries}>
        <AuthPage />
      </MemoryRouter>
    );

  const renderAuthPageWithProbe = (initialEntries: string[] = ['/login']) =>
    render(
      <MemoryRouter initialEntries={initialEntries}>
        <AuthPage />
        <LocationProbe />
      </MemoryRouter>
    );

  beforeEach(() => {
    vi.restoreAllMocks();
    mockLogin.mockReset().mockResolvedValue(undefined);
    mockRegister.mockReset().mockResolvedValue(undefined);
    mockLogout.mockReset();
    mockForgotPassword.mockReset().mockResolvedValue('Kode verifikasi telah dikirim ke email Anda.');
    mockResetPassword.mockReset().mockResolvedValue('Kata sandi Anda berhasil diperbarui.');
    mockCompleteOAuthLogin.mockReset().mockResolvedValue(undefined);

    vi.spyOn(apiClient, 'getAuthProviders').mockResolvedValue({ google_enabled: false });
    vi.spyOn(AuthContextModule, 'useAuth').mockReturnValue({
      user: null,
      token: null,
      isAuthenticated: false,
      isLoading: false,
      login: mockLogin,
      register: mockRegister,
      logout: mockLogout,
      forgotPassword: mockForgotPassword,
      resetPassword: mockResetPassword,
      completeOAuthLogin: mockCompleteOAuthLogin,
    });
  });

  it('renders login form by default and does not show full name input', () => {
    renderAuthPage();

    expect(screen.getByRole('heading', { name: /Rezekify/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Masuk' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Daftar Akun/i })).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/nama@email.com/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/••••••••/i)).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Nama Lengkap Anda/i)).not.toBeInTheDocument();
    expect(screen.queryByText('Minimal 8 karakter.')).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText(/••••••••/i)).toHaveAttribute('minlength', '6');
    expect(screen.getByRole('button', { name: /Masuk ke Rezekify/i })).toBeInTheDocument();
  });

  it('switches between login and register tabs', () => {
    renderAuthPage();

    // Switch to register tab
    const registerTab = screen.getByRole('button', { name: /Daftar Akun/i });
    fireEvent.click(registerTab);

    expect(screen.getByPlaceholderText(/Nama Lengkap Anda/i)).toBeInTheDocument();
    expect(screen.getByText('Minimal 8 karakter.')).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/••••••••/i)).toHaveAttribute('minlength', '8');
    expect(screen.getByRole('button', { name: /Buat Akun Sekarang/i })).toBeInTheDocument();

    // Switch back to login tab
    const loginTab = screen.getByRole('button', { name: 'Masuk' });
    fireEvent.click(loginTab);

    expect(screen.queryByPlaceholderText(/Nama Lengkap Anda/i)).not.toBeInTheDocument();
    expect(screen.queryByText('Minimal 8 karakter.')).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText(/••••••••/i)).toHaveAttribute('minlength', '6');
    expect(screen.getByRole('button', { name: /Masuk ke Rezekify/i })).toBeInTheDocument();
  });

  it('submits login form calling login(email, password)', async () => {
    renderAuthPage();

    fireEvent.change(screen.getByPlaceholderText(/nama@email.com/i), {
      target: { value: 'user@rezekify.id' },
    });
    fireEvent.change(screen.getByPlaceholderText(/••••••••/i), {
      target: { value: 'SecretPassword123' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Masuk ke Rezekify/i }));

    await waitFor(() => {
      expect(mockLogin).toHaveBeenCalledWith('user@rezekify.id', 'SecretPassword123');
    });
  });

  it('submits register form calling register(email, password, fullName)', async () => {
    renderAuthPage();

    // Switch to register tab
    fireEvent.click(screen.getByRole('button', { name: /Daftar Akun/i }));

    fireEvent.change(screen.getByPlaceholderText(/Nama Lengkap Anda/i), {
      target: { value: 'Ahmad Dahlan' },
    });
    fireEvent.change(screen.getByPlaceholderText(/nama@email.com/i), {
      target: { value: 'ahmad@rezekify.id' },
    });
    fireEvent.change(screen.getByPlaceholderText(/••••••••/i), {
      target: { value: 'AhmadSecure99' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Buat Akun Sekarang/i }));

    await waitFor(() => {
      expect(mockRegister).toHaveBeenCalledWith('ahmad@rezekify.id', 'AhmadSecure99', 'Ahmad Dahlan');
    });
  });

  it('displays error banner when login fails', async () => {
    mockLogin.mockRejectedValueOnce(new Error('Kombinasi email atau password salah.'));

    renderAuthPage();

    fireEvent.change(screen.getByPlaceholderText(/nama@email.com/i), {
      target: { value: 'wrong@rezekify.id' },
    });
    fireEvent.change(screen.getByPlaceholderText(/••••••••/i), {
      target: { value: 'WrongPass' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Masuk ke Rezekify/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Kombinasi email atau password salah.');
    });
  });

  it('displays error banner when register fails', async () => {
    mockRegister.mockRejectedValueOnce(new Error('Email sudah terdaftar.'));

    renderAuthPage();

    fireEvent.click(screen.getByRole('button', { name: /Daftar Akun/i }));

    fireEvent.change(screen.getByPlaceholderText(/Nama Lengkap Anda/i), {
      target: { value: 'Budi Hartono' },
    });
    fireEvent.change(screen.getByPlaceholderText(/nama@email.com/i), {
      target: { value: 'existing@rezekify.id' },
    });
    fireEvent.change(screen.getByPlaceholderText(/••••••••/i), {
      target: { value: 'BudiPass123' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Buat Akun Sekarang/i }));

    await waitFor(() => {
      expect(screen.getByText('Email sudah terdaftar.')).toBeInTheDocument();
    });
  });

  it('clears error banner when switching tabs', async () => {
    mockLogin.mockRejectedValueOnce(new Error('Kredensial salah'));

    renderAuthPage();

    fireEvent.change(screen.getByPlaceholderText(/nama@email.com/i), {
      target: { value: 'test@example.com' },
    });
    fireEvent.change(screen.getByPlaceholderText(/••••••••/i), {
      target: { value: 'password' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Masuk ke Rezekify/i }));

    await waitFor(() => {
      expect(screen.getByText('Kredensial salah')).toBeInTheDocument();
    });

    // Switch to register tab clears error
    fireEvent.click(screen.getByRole('button', { name: /Daftar Akun/i }));
    expect(screen.queryByText('Kredensial salah')).not.toBeInTheDocument();
  });

  it('switches to forgot password form when clicking "Lupa kata sandi?"', () => {
    renderAuthPage();

    const forgotPasswordLink = screen.getByRole('button', { name: /Lupa kata sandi\?/i });
    fireEvent.click(forgotPasswordLink);

    expect(screen.getByRole('button', { name: /Kirim Kode Verifikasi/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Kembali ke Masuk/i })).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/nama@email.com/i)).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/••••••••/i)).not.toBeInTheDocument();
  });

  it('submits email in forgot password form, calls forgotPassword(email), and advances to OTP entry', async () => {
    renderAuthPage();

    fireEvent.click(screen.getByRole('button', { name: /Lupa kata sandi\?/i }));
    fireEvent.change(screen.getByPlaceholderText(/nama@email.com/i), {
      target: { value: 'user@rezekify.id' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Kirim Kode Verifikasi/i }));

    await waitFor(() => {
      expect(mockForgotPassword).toHaveBeenCalledWith('user@rezekify.id');
    });

    expect(screen.getByText(/user@rezekify.id/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/123456/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Kata sandi baru/i)).toBeInTheDocument();
    expect(screen.getByText('Minimal 8 karakter.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Perbarui Kata Sandi/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Kirim ulang kode/i })).toBeInTheDocument();
  });

  it('submits OTP and new password, calls resetPassword(email, otp, newPassword), and transitions back to login with success message', async () => {
    renderAuthPage();

    fireEvent.click(screen.getByRole('button', { name: /Lupa kata sandi\?/i }));
    fireEvent.change(screen.getByPlaceholderText(/nama@email.com/i), {
      target: { value: 'user@rezekify.id' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Kirim Kode Verifikasi/i }));

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/123456/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByPlaceholderText(/123456/i), {
      target: { value: '654321' },
    });
    fireEvent.change(screen.getByPlaceholderText(/Kata sandi baru/i), {
      target: { value: 'NewSecret123!' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Perbarui Kata Sandi/i }));

    await waitFor(() => {
      expect(mockResetPassword).toHaveBeenCalledWith('user@rezekify.id', '654321', 'NewSecret123!');
    });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Masuk ke Rezekify/i })).toBeInTheDocument();
    });
    expect(screen.getByRole('status')).toHaveTextContent(/Kata sandi Anda berhasil diperbarui/i);
  });

  it('displays error banner when forgotPassword fails', async () => {
    mockForgotPassword.mockRejectedValueOnce(new Error('Email tidak ditemukan.'));

    renderAuthPage();

    fireEvent.click(screen.getByRole('button', { name: /Lupa kata sandi\?/i }));
    fireEvent.change(screen.getByPlaceholderText(/nama@email.com/i), {
      target: { value: 'unknown@rezekify.id' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Kirim Kode Verifikasi/i }));

    await waitFor(() => {
      expect(screen.getByText('Email tidak ditemukan.')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /Kirim Kode Verifikasi/i })).toBeInTheDocument();
  });

  it('displays error banner when resetPassword fails', async () => {
    mockResetPassword.mockRejectedValueOnce(new Error('Kode OTP tidak valid atau sudah kedaluwarsa.'));

    renderAuthPage();

    fireEvent.click(screen.getByRole('button', { name: /Lupa kata sandi\?/i }));
    fireEvent.change(screen.getByPlaceholderText(/nama@email.com/i), {
      target: { value: 'user@rezekify.id' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Kirim Kode Verifikasi/i }));

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/123456/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByPlaceholderText(/123456/i), {
      target: { value: '000000' },
    });
    fireEvent.change(screen.getByPlaceholderText(/Kata sandi baru/i), {
      target: { value: 'NewSecret123!' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Perbarui Kata Sandi/i }));

    await waitFor(() => {
      expect(screen.getByText('Kode OTP tidak valid atau sudah kedaluwarsa.')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /Perbarui Kata Sandi/i })).toBeInTheDocument();
  });

  it('calls forgotPassword again when clicking "Kirim ulang kode"', async () => {
    renderAuthPage();

    fireEvent.click(screen.getByRole('button', { name: /Lupa kata sandi\?/i }));
    fireEvent.change(screen.getByPlaceholderText(/nama@email.com/i), {
      target: { value: 'user@rezekify.id' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Kirim Kode Verifikasi/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Kirim ulang kode/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Kirim ulang kode/i }));

    await waitFor(() => {
      expect(mockForgotPassword).toHaveBeenCalledTimes(2);
    });
  });

  it('switches back to login form when clicking "Kembali ke Masuk"', () => {
    renderAuthPage();

    fireEvent.click(screen.getByRole('button', { name: /Lupa kata sandi\?/i }));
    expect(screen.getByRole('button', { name: /Kembali ke Masuk/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Kembali ke Masuk/i }));

    expect(screen.getByRole('button', { name: /Masuk ke Rezekify/i })).toBeInTheDocument();
  });

  it('validates new password length >= 8 characters on reset password submit', async () => {
    renderAuthPage();

    fireEvent.click(screen.getByRole('button', { name: /Lupa kata sandi\?/i }));
    fireEvent.change(screen.getByPlaceholderText(/nama@email.com/i), {
      target: { value: 'user@rezekify.id' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Kirim Kode Verifikasi/i }));

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/123456/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByPlaceholderText(/123456/i), {
      target: { value: '123456' },
    });
    fireEvent.change(screen.getByPlaceholderText(/Kata sandi baru/i), {
      target: { value: 'short' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Perbarui Kata Sandi/i }));

    await waitFor(() => {
      expect(screen.getByText('Kata sandi baru minimal 8 karakter.')).toBeInTheDocument();
    });
    expect(mockResetPassword).not.toHaveBeenCalled();
  });

  it('verifies accessibility and input constraints on OTP and reset password inputs', async () => {
    renderAuthPage();

    const forgotBtn = screen.getByRole('button', { name: /Lupa kata sandi\?/i });
    expect(forgotBtn.className).toContain('min-h-[38px]');

    fireEvent.click(forgotBtn);
    fireEvent.change(screen.getByPlaceholderText(/nama@email.com/i), {
      target: { value: 'user@rezekify.id' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Kirim Kode Verifikasi/i }));

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/123456/i)).toBeInTheDocument();
    });

    const otpInput = screen.getByPlaceholderText(/123456/i);
    expect(otpInput).toHaveAttribute('autocomplete', 'one-time-code');

    const passwordInput = screen.getByPlaceholderText(/Kata sandi baru/i);
    expect(passwordInput).toHaveAttribute('minlength', '8');
    expect(passwordInput).toHaveAttribute('maxlength', '72');
  });

  it('activates 60-second cooldown timer on Kirim ulang kode button when clicked', async () => {
    renderAuthPage();

    fireEvent.click(screen.getByRole('button', { name: /Lupa kata sandi\?/i }));
    fireEvent.change(screen.getByPlaceholderText(/nama@email.com/i), {
      target: { value: 'user@rezekify.id' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Kirim Kode Verifikasi/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Kirim ulang kode/i })).toBeInTheDocument();
    });

    const resendBtn = screen.getByRole('button', { name: /Kirim ulang kode/i });
    expect(resendBtn).not.toBeDisabled();

    fireEvent.click(resendBtn);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Kirim ulang kode \(\d+s\)/i })).toBeDisabled();
    });
  });

  it('maintains active mode form container during transitions', () => {
    const { container } = renderAuthPage();
    const form = container.querySelector('form');
    expect(form).toBeInTheDocument();
    expect(form?.className).toContain('space-y-4');

    // Switch to register
    fireEvent.click(screen.getByRole('button', { name: /Daftar Akun/i }));
    expect(container.querySelector('form')).toBeInTheDocument();

    // Switch to forgot password
    fireEvent.click(screen.getByRole('button', { name: 'Masuk' }));
    fireEvent.click(screen.getByRole('button', { name: /Lupa kata sandi\?/i }));
    expect(container.querySelector('form')).toBeInTheDocument();
  });

  it('shows session_expired and logged_out banners from URL search params', () => {
    renderAuthPage(['/login?reason=session_expired']);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Sesi Anda telah berakhir. Silakan masuk kembali untuk melanjutkan.'
    );

    renderAuthPage(['/login?reason=logged_out']);
    expect(screen.getByRole('status')).toHaveTextContent('Anda telah keluar dari akun.');
  });

  it('normalizes empty or network errors on submit with Indonesian fallback', async () => {
    mockLogin.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    renderAuthPage();

    fireEvent.change(screen.getByPlaceholderText(/nama@email.com/i), {
      target: { value: 'user@rezekify.id' },
    });
    fireEvent.change(screen.getByPlaceholderText(/••••••••/i), {
      target: { value: 'Secret123' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Masuk ke Rezekify/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Koneksi internet terputus. Periksa jaringan Anda lalu coba lagi.'
      );
    });
  });

  it('hides Google OAuth button when google_enabled is false', async () => {
    vi.spyOn(apiClient, 'getAuthProviders').mockResolvedValueOnce({ google_enabled: false });
    renderAuthPage();

    await waitFor(() => {
      expect(apiClient.getAuthProviders).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole('button', { name: /Lanjutkan dengan Google/i })).not.toBeInTheDocument();
  });

  it('shows Google OAuth button on login and register tabs when google_enabled is true and hides on forgot/reset password', async () => {
    vi.spyOn(apiClient, 'getAuthProviders').mockResolvedValueOnce({ google_enabled: true });
    renderAuthPage();

    expect(
      await screen.findByRole('button', { name: /Lanjutkan dengan Google/i })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Daftar Akun/i }));
    expect(screen.getByRole('button', { name: /Lanjutkan dengan Google/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Masuk' }));
    fireEvent.click(screen.getByRole('button', { name: /Lupa kata sandi\?/i }));
    expect(screen.queryByRole('button', { name: /Lanjutkan dengan Google/i })).not.toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText(/nama@email.com/i), {
      target: { value: 'user@rezekify.id' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Kirim Kode Verifikasi/i }));
    await waitFor(() => {
      expect(screen.getByPlaceholderText(/123456/i)).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: /Lanjutkan dengan Google/i })).not.toBeInTheDocument();
  });

  it('navigates to getGoogleOAuthStartUrl() when clicking Google OAuth button', async () => {
    vi.spyOn(apiClient, 'getAuthProviders').mockResolvedValueOnce({ google_enabled: true });
    const assignMock = vi.fn();
    const originalLocation = window.location;
    delete (window as any).location;
    (window as any).location = { ...originalLocation, assign: assignMock };

    try {
      renderAuthPage();
      const googleButton = await screen.findByRole('button', { name: /Lanjutkan dengan Google/i });
      fireEvent.click(googleButton);

      expect(assignMock).toHaveBeenCalledTimes(1);
      expect(assignMock).toHaveBeenCalledWith(apiClient.getGoogleOAuthStartUrl());
      expect(screen.getByRole('button', { name: /Menyelesaikan masuk dengan Google/i })).toBeDisabled();
    } finally {
      (window as any).location = originalLocation;
    }
  });

  it('completes OAuth login on /login?oauth=google_success and navigates to /dashboard', async () => {
    renderAuthPageWithProbe(['/login?oauth=google_success']);

    await waitFor(() => {
      expect(mockCompleteOAuthLogin).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.getByTestId('location-probe')).toHaveTextContent('/dashboard');
    });
  });

  it('displays error alert and clears oauth query param when completeOAuthLogin fails', async () => {
    mockCompleteOAuthLogin.mockRejectedValueOnce(
      new Error('Sesi masuk Google tidak ditemukan. Silakan coba masuk kembali.')
    );

    renderAuthPageWithProbe(['/login?oauth=google_success']);

    await waitFor(() => {
      expect(mockCompleteOAuthLogin).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Sesi masuk Google tidak ditemukan. Silakan coba masuk kembali.'
    );
    expect(screen.getByTestId('location-probe')).toHaveTextContent(/^\/login$/);
  });

  it.each([
    [
      'cancelled',
      'Proses masuk dengan Google dibatalkan. Anda dapat mencoba lagi kapan saja.',
    ],
    [
      'invalid_state',
      'Sesi masuk Google telah kedaluwarsa. Silakan coba masuk dengan Google lagi.',
    ],
    [
      'unverified_email',
      'Email akun Google Anda belum terverifikasi. Verifikasi email di Google terlebih dahulu lalu coba lagi.',
    ],
    [
      'account_conflict',
      'Email ini sudah tertaut dengan akun Google lain. Masuk menggunakan kata sandi atau hubungi dukungan.',
    ],
    [
      'google_not_configured',
      'Masuk dengan Google belum aktif saat ini. Silakan masuk menggunakan email dan kata sandi.',
    ],
    [
      'oauth_failed',
      'Gagal masuk dengan Google. Silakan coba lagi atau gunakan email dan kata sandi.',
    ],
    [
      'unknown_code',
      'Gagal masuk dengan Google. Silakan coba lagi atau gunakan email dan kata sandi.',
    ],
  ])('displays exact UX copy for oauth_error=%s', (errorCode, expectedMessage) => {
    renderAuthPage([`/login?oauth_error=${errorCode}`]);

    expect(screen.getByRole('alert')).toHaveTextContent(expectedMessage);
  });

  it('shows Google connecting overlay after clicking Google login, before redirect completes', async () => {
    vi.spyOn(apiClient, 'getAuthProviders').mockResolvedValueOnce({ google_enabled: true });
    const assignMock = vi.fn();
    const originalLocation = window.location;
    delete (window as any).location;
    (window as any).location = { ...originalLocation, assign: assignMock };

    try {
      renderAuthPage();
      const googleButton = await screen.findByRole('button', { name: /Lanjutkan dengan Google/i });
      expect(screen.queryByTestId('google-auth-overlay')).not.toBeInTheDocument();

      fireEvent.click(googleButton);

      const overlay = screen.getByTestId('google-auth-overlay');
      expect(overlay).toHaveAttribute('role', 'status');
      expect(overlay).toHaveTextContent('Menghubungkan akun Google Anda...');
      expect(assignMock).toHaveBeenCalledWith(apiClient.getGoogleOAuthStartUrl());
    } finally {
      (window as any).location = originalLocation;
    }
  });

  it('clears Google connecting overlay when returning via back-forward cache', async () => {
    vi.spyOn(apiClient, 'getAuthProviders').mockResolvedValueOnce({ google_enabled: true });
    const assignMock = vi.fn();
    const originalLocation = window.location;
    delete (window as any).location;
    (window as any).location = { ...originalLocation, assign: assignMock };

    try {
      renderAuthPage();
      fireEvent.click(await screen.findByRole('button', { name: /Lanjutkan dengan Google/i }));
      expect(screen.getByTestId('google-auth-overlay')).toBeInTheDocument();

      fireEvent(window, Object.assign(new Event('pageshow'), { persisted: true }));

      expect(screen.queryByTestId('google-auth-overlay')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Lanjutkan dengan Google/i })).toBeEnabled();
    } finally {
      (window as any).location = originalLocation;
    }
  });

  it('shows transition overlay while google_success finalize is pending, then navigates to dashboard', async () => {
    let resolveFinalize: () => void = () => {};
    mockCompleteOAuthLogin.mockImplementationOnce(
      () => new Promise<void>((resolve) => { resolveFinalize = resolve; })
    );

    renderAuthPageWithProbe(['/login?oauth=google_success']);

    const overlay = await screen.findByTestId('google-auth-overlay');
    expect(overlay).toHaveTextContent('Menyelesaikan masuk dengan Google...');
    expect(screen.getByTestId('location-probe')).toHaveTextContent('/login?oauth=google_success');

    resolveFinalize();

    await waitFor(() => {
      expect(screen.getByTestId('location-probe')).toHaveTextContent('/dashboard');
    });
  });

  it('stops transition overlay and shows honest message when google_success finalize fails', async () => {
    mockCompleteOAuthLogin.mockRejectedValueOnce(
      new Error('Sesi masuk Google tidak ditemukan. Silakan coba masuk kembali.')
    );

    renderAuthPageWithProbe(['/login?oauth=google_success']);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Sesi masuk Google tidak ditemukan. Silakan coba masuk kembali.'
    );
    expect(screen.queryByTestId('google-auth-overlay')).not.toBeInTheDocument();
  });

  it('shows no overlay and the cancelled message when Google login is cancelled', () => {
    renderAuthPage(['/login?oauth_error=cancelled']);

    expect(screen.queryByTestId('google-auth-overlay')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Proses masuk dengan Google dibatalkan. Anda dapat mencoba lagi kapan saja.'
    );
  });

  it('shows session-check overlay while an existing session is being verified on /login', () => {
    vi.spyOn(AuthContextModule, 'useAuth').mockReturnValue({
      user: null,
      token: 'stored-token',
      isAuthenticated: false,
      isLoading: true,
      login: mockLogin,
      register: mockRegister,
      logout: mockLogout,
      forgotPassword: mockForgotPassword,
      resetPassword: mockResetPassword,
      completeOAuthLogin: mockCompleteOAuthLogin,
    });

    renderAuthPage();

    expect(screen.getByTestId('google-auth-overlay')).toHaveTextContent('Memeriksa sesi Anda...');
  });

  it('uses noValidate on auth form, shows Indonesian inline validation, and keeps 40px touch target on password toggle', async () => {
    const { container } = renderAuthPage();
    const form = container.querySelector('form');
    expect(form).toHaveAttribute('novalidate');

    const toggleBtn = screen.getByRole('button', { name: 'Tampilkan kata sandi' });
    expect(toggleBtn).toHaveClass('w-10', 'h-10');

    fireEvent.click(screen.getByRole('button', { name: /Masuk ke Rezekify/i }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/Alamat email wajib diisi/i);
    });
    expect(mockLogin).not.toHaveBeenCalled();
  });
});
