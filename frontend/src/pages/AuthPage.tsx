import React, { useState, useEffect, useRef } from 'react';
import { LayoutGroup, motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { Button, Spinner } from '@heroui/react';
import {
  Lock,
  Mail,
  User,
  ArrowRight,
  Loader2,
  AlertCircle,
  ArrowLeft,
  Bot,
  CheckCircle2,
  Sparkles,
  Coffee,
  Send,
  KeyRound,
  Eye,
  EyeOff,
  RotateCcw,
} from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { getAuthProviders, getGoogleOAuthStartUrl } from '../services/apiClient';
import { PILL_SPRING, TAUT_EASE } from '../utils/motion';
import { normalizeApiError } from '../utils/errorMessages';
// @ts-ignore
import rezekifyLogo from '../assets/icon_text_rezekify.png';
// @ts-ignore
import vigrisLabsLogo from '../assets/icon_text_vigrislabs.png';

export type AuthMode = 'login' | 'register' | 'forgot_password' | 'reset_password';

const OAUTH_ERROR_MESSAGES: Record<string, string> = {
  cancelled: 'Proses masuk dengan Google dibatalkan. Anda dapat mencoba lagi kapan saja.',
  invalid_state: 'Sesi masuk Google telah kedaluwarsa. Silakan coba masuk dengan Google lagi.',
  unverified_email:
    'Email akun Google Anda belum terverifikasi. Verifikasi email di Google terlebih dahulu lalu coba lagi.',
  account_conflict:
    'Email ini sudah tertaut dengan akun Google lain. Masuk menggunakan kata sandi atau hubungi dukungan.',
  google_not_configured:
    'Masuk dengan Google belum aktif saat ini. Silakan masuk menggunakan email dan kata sandi.',
};

const DEFAULT_OAUTH_ERROR_MESSAGE =
  'Gagal masuk dengan Google. Silakan coba lagi atau gunakan email dan kata sandi.';

function GoogleMark() {
  return (
    <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
      />
    </svg>
  );
}

export const AuthPage: React.FC = () => {
  const [mode, setMode] = useState<AuthMode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [googleEnabled, setGoogleEnabled] = useState(false);

  const isMountedRef = useRef(true);
  const oauthHandledRef = useRef(false);

  const { isAuthenticated, isLoading: isSessionLoading, login, register, forgotPassword, resetPassword, completeOAuthLogin } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const reason = searchParams.get('reason');
  const oauth = searchParams.get('oauth');
  const oauthError = searchParams.get('oauth_error');
  // ponytail: phase (not boolean) so overlay copy stays honest per gap; session check reuses same overlay
  const [oauthPhase, setOauthPhase] = useState<'idle' | 'redirecting' | 'finalizing'>(() =>
    oauth === 'google_success' ? 'finalizing' : 'idle'
  );
  const isOAuthLoading = oauthPhase !== 'idle';
  const shouldReduceMotion = useReducedMotion();

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    getAuthProviders(controller.signal).then((providers) => {
      if (!controller.signal.aborted && providers.google_enabled) {
        setGoogleEnabled(true);
      }
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (reason === 'session_expired') {
      setErrorMessage('Sesi Anda telah berakhir. Silakan masuk kembali untuk melanjutkan.');
      setSuccessMessage(null);
    } else if (reason === 'logged_out') {
      setSuccessMessage('Anda telah keluar dari akun.');
      setErrorMessage(null);
    }
  }, [reason]);

  useEffect(() => {
    if (oauthError) {
      setErrorMessage(OAUTH_ERROR_MESSAGES[oauthError] ?? DEFAULT_OAUTH_ERROR_MESSAGE);
      setSuccessMessage(null);
    }
  }, [oauthError]);

  useEffect(() => {
    if (oauth !== 'google_success' || oauthHandledRef.current) return;
    oauthHandledRef.current = true;
    setOauthPhase('finalizing');
    setErrorMessage(null);
    setSuccessMessage(null);

    const finalizeGoogleLogin = async () => {
      try {
        if (!completeOAuthLogin) {
          throw new Error('Fitur masuk dengan Google tidak tersedia.');
        }
        await completeOAuthLogin();
        if (!isMountedRef.current) return;
        navigate('/dashboard', { replace: true });
      } catch (err: unknown) {
        if (!isMountedRef.current) return;
        setErrorMessage(
          normalizeApiError(err, 'Gagal menyelesaikan masuk dengan Google. Silakan coba lagi.')
        );
        setOauthPhase('idle');
        navigate('/login', { replace: true });
      }
    };

    void finalizeGoogleLogin();
  }, [oauth, completeOAuthLogin, navigate]);

  useEffect(() => {
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setOauthPhase('idle');
    };
    window.addEventListener('pageshow', handlePageShow);
    return () => window.removeEventListener('pageshow', handlePageShow);
  }, []);

  useEffect(() => {
    if (isAuthenticated) {
      navigate('/dashboard', { replace: true });
    }
  }, [isAuthenticated, navigate]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setInterval(() => {
      setResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

  const handleTabChange = (newMode: 'login' | 'register') => {
    setMode(newMode);
    setErrorMessage(null);
    setSuccessMessage(null);
    setResendCooldown(0);
  };

  const handleForgotPasswordClick = () => {
    setMode('forgot_password');
    setErrorMessage(null);
    setSuccessMessage(null);
  };

  const handleBackToLogin = () => {
    setMode('login');
    setErrorMessage(null);
    setSuccessMessage(null);
    setResendCooldown(0);
  };

  const handleGoogleLogin = () => {
    setErrorMessage(null);
    setSuccessMessage(null);
    setOauthPhase('redirecting');
    try {
      window.location.assign(getGoogleOAuthStartUrl());
    } catch {
      setOauthPhase('idle');
      setErrorMessage(DEFAULT_OAUTH_ERROR_MESSAGE);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setIsSubmitting(true);

    try {
      if (mode === 'login') {
        setSuccessMessage(null);
        if (!email.trim()) {
          throw new Error('Alamat email wajib diisi. Masukkan email akun Anda lalu coba masuk kembali.');
        }
        if (!password) {
          throw new Error('Kata sandi wajib diisi. Masukkan kata sandi Anda lalu coba masuk kembali.');
        }
        await login(email, password);
        navigate('/dashboard', { replace: true });
      } else if (mode === 'register') {
        setSuccessMessage(null);
        const trimmedName = fullName.trim();
        if (!trimmedName) {
          throw new Error('Nama lengkap wajib diisi. Masukkan nama Anda lalu coba daftar kembali.');
        }
        if (trimmedName.length < 2 || trimmedName.length > 100) {
          throw new Error('Nama lengkap harus antara 2 dan 100 karakter.');
        }
        if (!email.trim()) {
          throw new Error('Alamat email wajib diisi. Masukkan email Anda lalu coba daftar kembali.');
        }
        if (!password || password.length < 8) {
          throw new Error('Kata sandi minimal 8 karakter.');
        }
        await register(email, password, trimmedName);
        navigate('/dashboard', { replace: true });
      } else if (mode === 'forgot_password') {
        if (!email.trim()) {
          throw new Error('Alamat email wajib diisi.');
        }
        if (!forgotPassword) {
          throw new Error('Fitur pemulihan kata sandi tidak tersedia.');
        }
        const msg = await forgotPassword(email);
        setSuccessMessage(msg || 'Kode verifikasi telah dikirim ke kotak masuk Anda.');
        setMode('reset_password');
      } else if (mode === 'reset_password') {
        if (!otpCode.trim() || otpCode.trim().length !== 6) {
          throw new Error('Kode verifikasi harus 6 digit angka.');
        }
        if (!newPassword || newPassword.length < 8) {
          throw new Error('Kata sandi baru minimal 8 karakter.');
        }
        if (!resetPassword) {
          throw new Error('Fitur pemulihan kata sandi tidak tersedia.');
        }
        const msg = await resetPassword(email, otpCode, newPassword);
        setMode('login');
        setPassword('');
        setOtpCode('');
        setNewPassword('');
        setResendCooldown(0);
        setSuccessMessage(msg || 'Kata sandi Anda berhasil diperbarui. Silakan masuk menggunakan kata sandi baru.');
      }
    } catch (err: unknown) {
      setErrorMessage(
        normalizeApiError(err, 'Gagal memproses permintaan. Periksa koneksi Anda lalu coba lagi.')
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResendOtp = async () => {
    if (resendCooldown > 0) return;
    setErrorMessage(null);
    setIsResending(true);
    try {
      if (!forgotPassword) {
        throw new Error('Fitur pemulihan kata sandi tidak tersedia.');
      }
      const msg = await forgotPassword(email);
      setSuccessMessage(msg || 'Kode verifikasi baru telah dikirim.');
      setResendCooldown(60);
    } catch (err: unknown) {
      setErrorMessage(
        normalizeApiError(err, 'Gagal mengirim ulang kode. Periksa koneksi Anda lalu coba lagi.')
      );
    } finally {
      setIsResending(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#0c0c0e] text-slate-900 dark:text-slate-100 flex justify-center items-start pt-16 sm:pt-20 lg:pt-24 pb-12 p-4 lg:p-6 relative overflow-y-auto select-none transition-colors duration-300">
      <button
        onClick={() => navigate('/')}
        className="absolute top-6 left-6 lg:top-8 lg:left-8 z-30 flex items-center gap-2 px-4 py-2.5 rounded-full bg-white/80 dark:bg-[#141417]/90 backdrop-blur-md border border-slate-200/80 dark:border-zinc-800/80 text-xs font-bold text-slate-700 dark:text-zinc-200 hover:border-emerald-500 hover:text-emerald-500 transition-all shadow-sm hover:scale-105"
      >
        <ArrowLeft className="w-4 h-4" />
        <span>Kembali ke Beranda</span>
      </button>

      <div className="w-full max-w-6xl grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-start relative z-10">
        <motion.div
          initial={{ opacity: 0, x: -24 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.45, ease: TAUT_EASE }}
          className="lg:col-span-6 space-y-6 text-left hidden lg:block pr-2"
        >
          <div>
            <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-emerald-500/10 dark:bg-emerald-500/20 border border-emerald-500/30 text-teal-700 dark:text-emerald-400 text-xs font-bold tracking-wide backdrop-blur-md shadow-sm">
              <span className="w-2 h-2 rounded-full bg-emerald-500" />
              Asisten Keuangan AI
            </div>
          </div>

          <h1 className="text-3xl lg:text-4xl font-extrabold tracking-tight leading-tight text-slate-900 dark:text-white">
            Pencatatan Keuangan <br />
            <span className="text-teal-700 dark:text-emerald-400">
              Secepat Kirim Pesan
            </span>
          </h1>

          <div className="relative pt-2">
            <div className="absolute -top-3 right-4 z-20 bg-white/95 dark:bg-[#141417] backdrop-blur-xl border border-slate-200/80 dark:border-zinc-800/80 p-3 rounded-2xl shadow-xl transition-all duration-300 ease-out flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-emerald-500" />
              <p className="text-[11px] font-bold text-slate-800 dark:text-white">
                Otomatis Terkategori oleh AI <Sparkles className="w-3.5 h-3.5 text-emerald-400 inline ml-1" />
              </p>
            </div>

            <div className="w-full bg-white/70 dark:bg-[#141417]/90 backdrop-blur-2xl border border-slate-200/80 dark:border-zinc-800/80 rounded-[32px] p-5 shadow-2xl shadow-black/10 space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-slate-900/10 dark:border-zinc-800/80">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-full bg-teal-600 flex items-center justify-center text-white font-bold text-xs shadow-md">
                    <Bot className="w-4 h-4" />
                  </div>
                  <div>
                    <p className="text-xs font-bold text-slate-900 dark:text-white">Asisten AI Rezekify</p>
                    <p className="text-[9px] text-teal-700 dark:text-emerald-300 font-semibold">Aktif • Siap Mencatat</p>
                  </div>
                </div>
                <span className="text-[10px] bg-teal-500/15 text-teal-700 dark:text-teal-300 border border-teal-500/30 px-2.5 py-0.5 rounded-full font-bold">
                  Chat AI
                </span>
              </div>

              <div className="space-y-3 text-left">
                <div className="flex justify-end">
                  <div className="bg-zinc-800 text-zinc-100 border border-zinc-700/60 p-3 rounded-2xl rounded-tr-none max-w-[85%] shadow-md">
                    <p className="text-xs font-semibold">
                      "Barusan beli kopi & makan siang Rp 65.000 via QRIS Mandiri" <Coffee className="w-4 h-4 text-emerald-400 inline mr-1" />
                    </p>
                    <span className="text-[9px] font-medium text-zinc-400 block text-right mt-1">12:38 PM</span>
                  </div>
                </div>

                <div className="flex justify-start">
                  <div className="bg-white/90 dark:bg-white/20 backdrop-blur-md border border-emerald-500/30 dark:border-white/20 text-slate-800 dark:text-white p-3.5 rounded-2xl rounded-tl-none max-w-[90%] space-y-2 shadow-md">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-teal-700 dark:text-emerald-300">
                      <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                      <span>Transaksi Berhasil Dicatat!</span>
                    </div>

                    <div className="bg-slate-100 dark:bg-slate-900/50 p-2.5 rounded-xl text-[11px] space-y-1 font-mono border border-slate-200 dark:border-white/10">
                      <p className="flex justify-between">
                        <span className="text-slate-500 dark:text-slate-300">Nominal:</span>
                        <strong className="text-teal-700 dark:text-emerald-300">Rp 65.000</strong>
                      </p>
                      <p className="flex justify-between">
                        <span className="text-slate-500 dark:text-slate-300">Kategori:</span>
                        <strong className="text-slate-800 dark:text-white">Makanan & Minuman</strong>
                      </p>
                      <p className="flex justify-between">
                        <span className="text-slate-500 dark:text-slate-300">Sumber:</span>
                        <strong className="text-slate-800 dark:text-white">QRIS Mandiri</strong>
                      </p>
                    </div>

                    <p className="text-[10px] text-teal-700 dark:text-emerald-200/90 italic font-medium">
                      &quot;Sisa Batas Aman Harian Anda masih aman (Rp 185.000).&quot;
                    </p>
                  </div>
                </div>
              </div>

              <div className="pt-1">
                <div className="bg-white/90 dark:bg-white/10 backdrop-blur-md border border-emerald-500/30 dark:border-white/20 rounded-full px-4 py-2 flex items-center justify-between text-xs text-slate-600 dark:text-slate-300 shadow-inner">
                  <span className="text-[11px]">Ketik transaksi atau unggah foto struk...</span>
                  <div className="w-6 h-6 rounded-full bg-teal-600 text-white flex items-center justify-center font-bold text-xs">
                    <Send className="w-3 h-3" />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </motion.div>

        <motion.div
          initial={{ opacity: 0, y: 18, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.38, delay: 0.06, ease: TAUT_EASE }}
          className="lg:col-span-6 w-full flex justify-center self-start"
        >
          <div className="bg-white/90 dark:bg-[#141417] backdrop-blur-3xl border border-slate-200/80 dark:border-zinc-800/80 rounded-[36px] p-6 sm:p-10 shadow-2xl shadow-black/20 relative z-10 text-left transition-all w-full max-w-[480px] min-h-[580px] sm:min-h-[620px] flex flex-col justify-between">
            <div>
              <div className="text-center mb-6 space-y-2">
                <h2 className="sr-only">Rezekify</h2>
                <div className="flex justify-center items-center">
                  <img
                    src={rezekifyLogo}
                    alt="Rezekify Logo"
                    className="h-12 sm:h-14 w-auto object-contain drop-shadow-sm"
                    onError={(e) => {
                      (e.target as HTMLElement).style.display = 'none';
                    }}
                  />
                </div>
                <p className="text-xs text-slate-600 dark:text-zinc-400 font-medium">
                  Asisten Keuangan Pribadi Berbasis AI
                </p>
              </div>

              {/* Tab Switcher with fluid sliding pill */}
              {(mode === 'login' || mode === 'register') && (
                <LayoutGroup id="auth-mode-tabs">
                  <div className="relative flex bg-slate-100 dark:bg-zinc-900/60 p-1.5 rounded-2xl border border-slate-200/80 dark:border-zinc-800/80 mb-6 select-none overflow-hidden">
                    <button
                      type="button"
                      onClick={() => handleTabChange('login')}
                      className={`relative flex-1 py-3 text-xs font-extrabold rounded-xl transition-colors duration-200 cursor-pointer text-center ${
                        mode === 'login'
                          ? 'text-white'
                          : 'text-slate-600 dark:text-zinc-400 hover:text-teal-500'
                      }`}
                    >
                      {mode === 'login' && (
                        <motion.div
                          layoutId="auth-mode-pill"
                          transition={PILL_SPRING}
                          className="absolute inset-0 rounded-xl bg-teal-600 shadow-md shadow-teal-950/30 pointer-events-none"
                        />
                      )}
                      <span className="relative z-10">Masuk</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleTabChange('register')}
                      className={`relative flex-1 py-3 text-xs font-extrabold rounded-xl transition-colors duration-200 cursor-pointer text-center ${
                        mode === 'register'
                          ? 'text-white'
                          : 'text-slate-600 dark:text-zinc-400 hover:text-teal-500'
                      }`}
                    >
                      {mode === 'register' && (
                        <motion.div
                          layoutId="auth-mode-pill"
                          transition={PILL_SPRING}
                          className="absolute inset-0 rounded-xl bg-teal-600 shadow-md shadow-teal-950/30 pointer-events-none"
                        />
                      )}
                      <span className="relative z-10">Daftar Akun</span>
                    </button>
                  </div>
                </LayoutGroup>
              )}

              {/* Header for Forgot Password */}
              {mode === 'forgot_password' && (
                <div className="mb-6 text-center">
                  <div className="inline-flex items-center justify-center p-3 bg-emerald-500/10 border border-emerald-500/30 rounded-2xl mb-2 text-emerald-600 dark:text-emerald-400">
                    <KeyRound className="w-5 h-5" />
                  </div>
                  <h2 className="text-base font-extrabold text-slate-900 dark:text-white">Lupa Kata Sandi</h2>
                  <p className="text-xs text-slate-600 dark:text-zinc-400 mt-1">
                    Masukkan alamat email akun Anda untuk menerima 6-digit kode verifikasi OTP.
                  </p>
                </div>
              )}

              {/* Header for Reset Password */}
              {mode === 'reset_password' && (
                <div className="mb-6 text-center">
                  <div className="inline-flex items-center justify-center p-3 bg-emerald-500/10 border border-emerald-500/30 rounded-2xl mb-2 text-emerald-600 dark:text-emerald-400">
                    <KeyRound className="w-5 h-5" />
                  </div>
                  <h2 className="text-base font-extrabold text-slate-900 dark:text-white">Atur Ulang Kata Sandi</h2>
                  <p className="text-xs text-slate-600 dark:text-zinc-400 mt-1">
                    Kode verifikasi telah dikirim ke{' '}
                    <span className="font-extrabold text-slate-900 dark:text-emerald-400">{email}</span>
                  </p>
                </div>
              )}

              {/* Feedback Banners */}
              {errorMessage && (
                <div
                  role="alert"
                  className="mb-5 p-3.5 bg-rose-500/10 dark:bg-rose-950/60 border border-rose-500/40 rounded-2xl text-xs text-rose-600 dark:text-rose-300 flex items-start gap-2.5 font-semibold"
                >
                  <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                  <span>{errorMessage}</span>
                </div>
              )}

              {successMessage && (
                <div
                  role="status"
                  className="mb-5 p-3.5 bg-emerald-500/10 dark:bg-emerald-950/60 border border-emerald-500/40 rounded-2xl text-xs text-emerald-700 dark:text-emerald-300 flex items-start gap-2.5 font-semibold"
                >
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                  <span>{successMessage}</span>
                </div>
              )}

              {/* Forms */}
              {/* ponytail: auth key preserves form shell between login and register; upgrade to shared layoutId if inputs ever morph geometry */}
              <AnimatePresence mode="wait">
                <motion.form
                  noValidate
                  key={mode === 'login' || mode === 'register' ? 'auth' : mode}
                  onSubmit={handleSubmit}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0, transition: { duration: 0.2, ease: TAUT_EASE } }}
                  exit={{ opacity: 0, y: -8, transition: { duration: 0.14, ease: TAUT_EASE } }}
                  className="space-y-4"
                >
                  {(mode === 'login' || mode === 'register') && (
                    <>
                      <AnimatePresence initial={false}>
                        {mode === 'register' && (
                          <motion.div
                            key="register-fullname"
                            initial={{ opacity: 0, height: 0, y: -16 }}
                            animate={{ opacity: 1, height: 'auto', y: 0, transition: { duration: 0.2, ease: TAUT_EASE } }}
                            exit={{ opacity: 0, height: 0, y: -16, transition: { duration: 0.14, ease: TAUT_EASE } }}
                            className="overflow-hidden"
                          >
                            <div className="pb-1">
                              <label htmlFor="auth-fullname" className="block text-xs font-extrabold text-slate-800 dark:text-zinc-200 mb-1.5">
                                Nama Lengkap
                              </label>
                              <div className="relative">
                                <User className="w-4 h-4 text-emerald-500 absolute left-3.5 top-3.5 pointer-events-none" />
                                <input
                                  id="auth-fullname"
                                  type="text"
                                  required
                                  value={fullName}
                                  onChange={(e) => setFullName(e.target.value)}
                                  placeholder="Nama Lengkap Anda"
                                  className="w-full bg-white dark:bg-[#0c0c0e] border border-slate-200 dark:border-zinc-800 rounded-2xl pl-10 pr-4 py-3 text-sm placeholder-slate-400 dark:placeholder-zinc-500 text-slate-900 dark:text-white focus:outline-none focus:border-zinc-600 focus:ring-1 focus:ring-zinc-600 transition-all shadow-sm"
                                />
                              </div>
                            </div>
                          </motion.div>
                        )}
                      </AnimatePresence>

                      <div>
                        <label htmlFor="auth-email" className="block text-xs font-extrabold text-slate-800 dark:text-zinc-200 mb-1.5">
                          Alamat Email
                        </label>
                        <div className="relative">
                          <Mail className="w-4 h-4 text-emerald-500 absolute left-3.5 top-3.5 pointer-events-none" />
                          <input
                            id="auth-email"
                            type="email"
                            required
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            placeholder="nama@email.com"
                            className="w-full bg-white dark:bg-[#0c0c0e] border border-slate-200 dark:border-zinc-800 rounded-2xl pl-10 pr-4 py-3 text-sm placeholder-slate-400 dark:placeholder-zinc-500 text-slate-900 dark:text-white focus:outline-none focus:border-zinc-600 focus:ring-1 focus:ring-zinc-600 transition-all shadow-sm"
                          />
                        </div>
                      </div>

                      <div>
                        <label htmlFor="auth-password" className="block text-xs font-extrabold text-slate-800 dark:text-zinc-200 mb-1.5">
                          Kata Sandi
                        </label>
                        <div className="relative">
                          <Lock className="w-4 h-4 text-emerald-500 absolute left-3.5 top-3.5 pointer-events-none" />
                          <input
                            id="auth-password"
                            type={showPassword ? 'text' : 'password'}
                            required
                            minLength={mode === 'register' ? 8 : 6}
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            placeholder="••••••••"
                            className="w-full bg-white dark:bg-[#0c0c0e] border border-slate-200 dark:border-zinc-800 rounded-2xl pl-10 pr-12 py-3 text-sm placeholder-slate-400 dark:placeholder-zinc-500 text-slate-900 dark:text-white focus:outline-none focus:border-zinc-600 focus:ring-1 focus:ring-zinc-600 transition-all shadow-sm"
                          />
                          <button
                            type="button"
                            aria-label={showPassword ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'}
                            onClick={() => setShowPassword(!showPassword)}
                            className="absolute right-1.5 top-1/2 -translate-y-1/2 w-10 h-10 flex items-center justify-center rounded-xl text-slate-600 hover:text-slate-800 dark:text-zinc-400 dark:hover:text-zinc-200 transition-colors"
                          >
                            {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        </div>
                        {mode === 'register' && (
                          <p className="mt-1.5 text-[11px] font-medium text-slate-600 dark:text-zinc-400">
                            Minimal 8 karakter.
                          </p>
                        )}
                      </div>

                      {mode === 'login' && (
                        <div className="flex justify-end -mt-1">
                          <button
                            type="button"
                            onClick={handleForgotPasswordClick}
                            className="text-xs text-teal-700 dark:text-emerald-400 hover:underline font-bold transition-colors cursor-pointer py-1 min-h-[38px] flex items-center"
                          >
                            Lupa kata sandi?
                          </button>
                        </div>
                      )}

                      <motion.div whileTap={{ scale: 0.98 }} className="w-full">
                        <Button
                          type="submit"
                          isDisabled={isSubmitting || isOAuthLoading}
                          className="w-full mt-4 bg-teal-600 hover:bg-teal-500 active:bg-teal-700 text-white font-extrabold py-3.5 rounded-2xl flex items-center justify-center gap-2 transition-all shadow-lg shadow-teal-950/30 disabled:opacity-50 active:scale-[0.99] min-h-[48px] text-sm"
                        >
                          {isSubmitting ? (
                            <Loader2 className="w-5 h-5 animate-spin text-white" />
                          ) : (
                            <AnimatePresence mode="wait" initial={false}>
                              <motion.span
                                key={mode}
                                initial={{ opacity: 0, y: 6 }}
                                animate={{ opacity: 1, y: 0 }}
                                exit={{ opacity: 0, y: -6 }}
                                transition={{ duration: 0.16, ease: 'easeOut' }}
                                className="inline-flex items-center gap-2"
                              >
                                <span>{mode === 'login' ? 'Masuk ke Rezekify' : 'Buat Akun Sekarang'}</span>
                                <ArrowRight className="w-4 h-4" />
                              </motion.span>
                            </AnimatePresence>
                          )}
                        </Button>
                      </motion.div>

                      {googleEnabled && (
                        <>
                          <div className="relative flex items-center py-2">
                            <div className="flex-grow border-t border-slate-200 dark:border-zinc-800" />
                            <span className="shrink-0 mx-3 text-xs font-semibold text-slate-500 dark:text-zinc-400">
                              atau
                            </span>
                            <div className="flex-grow border-t border-slate-200 dark:border-zinc-800" />
                          </div>

                          <button
                            type="button"
                            onClick={handleGoogleLogin}
                            disabled={isSubmitting || isOAuthLoading}
                            className="w-full bg-white border border-slate-200 text-slate-800 hover:bg-slate-50 dark:bg-[#0c0c0e] dark:border-zinc-700 dark:text-zinc-100 dark:hover:bg-zinc-900 font-bold py-3 px-4 rounded-2xl min-h-[48px] flex items-center justify-center gap-3 text-sm transition-all shadow-sm disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                          >
                            <GoogleMark />
                            <span>
                              {isOAuthLoading
                                ? 'Menyelesaikan masuk dengan Google...'
                                : 'Lanjutkan dengan Google'}
                            </span>
                          </button>
                        </>
                      )}
                    </>
                  )}

                  {mode === 'forgot_password' && (
                    <>
                      <div>
                        <label htmlFor="auth-forgot-email" className="block text-xs font-extrabold text-slate-800 dark:text-zinc-200 mb-1.5">
                          Alamat Email
                        </label>
                        <div className="relative">
                          <Mail className="w-4 h-4 text-emerald-500 absolute left-3.5 top-3.5 pointer-events-none" />
                          <input
                            id="auth-forgot-email"
                            type="email"
                            required
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            placeholder="nama@email.com"
                            className="w-full bg-white dark:bg-[#0c0c0e] border border-slate-200 dark:border-zinc-800 rounded-2xl pl-10 pr-4 py-3 text-sm placeholder-slate-400 dark:placeholder-zinc-500 text-slate-900 dark:text-white focus:outline-none focus:border-zinc-600 focus:ring-1 focus:ring-zinc-600 transition-all shadow-sm"
                          />
                        </div>
                      </div>

                      <motion.div whileTap={{ scale: 0.98 }} className="w-full">
                        <Button
                          type="submit"
                          isDisabled={isSubmitting}
                          className="w-full mt-4 bg-teal-600 hover:bg-teal-500 active:bg-teal-700 text-white font-extrabold py-3.5 rounded-2xl flex items-center justify-center gap-2 transition-all shadow-lg shadow-teal-950/30 disabled:opacity-50 active:scale-[0.99] min-h-[48px] text-sm"
                        >
                          {isSubmitting ? (
                            <Loader2 className="w-5 h-5 animate-spin text-white" />
                          ) : (
                            <>
                              <span>Kirim Kode Verifikasi</span>
                              <ArrowRight className="w-4 h-4" />
                            </>
                          )}
                        </Button>
                      </motion.div>

                      <button
                        type="button"
                        onClick={handleBackToLogin}
                        className="w-full text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white text-xs font-bold py-2.5 rounded-2xl transition-all flex items-center justify-center gap-1.5 min-h-[44px] bg-transparent hover:bg-slate-100 dark:hover:bg-zinc-800/50"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" />
                        <span>Kembali ke Masuk</span>
                      </button>
                    </>
                  )}

                  {mode === 'reset_password' && (
                    <>
                      <div>
                        <label htmlFor="auth-otp" className="block text-xs font-extrabold text-slate-800 dark:text-zinc-200 mb-1.5">
                          Kode Verifikasi (6-Digit OTP)
                        </label>
                        <div className="relative">
                          <input
                            id="auth-otp"
                            type="text"
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            pattern="[0-9]*"
                            maxLength={6}
                            required
                            value={otpCode}
                            onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                            placeholder="123456"
                            className="w-full bg-white dark:bg-[#0c0c0e] border border-slate-200 dark:border-zinc-800 rounded-2xl px-4 py-3 text-center font-mono text-lg tracking-[0.3em] font-extrabold placeholder-slate-300 dark:placeholder-zinc-500 text-slate-900 dark:text-white focus:outline-none focus:border-zinc-600 focus:ring-1 focus:ring-zinc-600 transition-all shadow-sm"
                          />
                        </div>
                      </div>

                      <div>
                        <label htmlFor="auth-new-password" className="block text-xs font-extrabold text-slate-800 dark:text-zinc-200 mb-1.5">
                          Kata Sandi Baru
                        </label>
                        <div className="relative">
                          <Lock className="w-4 h-4 text-emerald-500 absolute left-3.5 top-3.5 pointer-events-none" />
                          <input
                            id="auth-new-password"
                            type={showNewPassword ? 'text' : 'password'}
                            required
                            minLength={8}
                            maxLength={72}
                            value={newPassword}
                            onChange={(e) => setNewPassword(e.target.value)}
                            placeholder="Kata sandi baru"
                            className="w-full bg-white dark:bg-[#0c0c0e] border border-slate-200 dark:border-zinc-800 rounded-2xl pl-10 pr-12 py-3 text-sm placeholder-slate-400 dark:placeholder-zinc-500 text-slate-900 dark:text-white focus:outline-none focus:border-zinc-600 focus:ring-1 focus:ring-zinc-600 transition-all shadow-sm"
                          />
                          <button
                            type="button"
                            aria-label={showNewPassword ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'}
                            onClick={() => setShowNewPassword(!showNewPassword)}
                            className="absolute right-1.5 top-1/2 -translate-y-1/2 w-10 h-10 flex items-center justify-center rounded-xl text-slate-600 hover:text-slate-800 dark:text-zinc-400 dark:hover:text-zinc-200 transition-colors"
                          >
                            {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        </div>
                        <p className="mt-1.5 text-[11px] font-medium text-slate-600 dark:text-zinc-400">
                          Minimal 8 karakter.
                        </p>
                      </div>

                      <motion.div whileTap={{ scale: 0.98 }} className="w-full">
                        <Button
                          type="submit"
                          isDisabled={isSubmitting}
                          className="w-full mt-4 bg-teal-600 hover:bg-teal-500 active:bg-teal-700 text-white font-extrabold py-3.5 rounded-2xl flex items-center justify-center gap-2 transition-all shadow-lg shadow-teal-950/30 disabled:opacity-50 active:scale-[0.99] min-h-[48px] text-sm"
                        >
                          {isSubmitting ? (
                            <Loader2 className="w-5 h-5 animate-spin text-white" />
                          ) : (
                            <>
                              <span>Perbarui Kata Sandi</span>
                              <ArrowRight className="w-4 h-4" />
                            </>
                          )}
                        </Button>
                      </motion.div>

                      <div className="flex items-center justify-between pt-2 text-xs">
                        <button
                          type="button"
                          disabled={isResending || resendCooldown > 0}
                          onClick={handleResendOtp}
                          className="text-teal-700 dark:text-emerald-400 hover:underline font-bold transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5 py-1 px-2 min-h-[38px]"
                        >
                          {isResending ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <RotateCcw className="w-3.5 h-3.5" />
                          )}
                          <span>
                            {resendCooldown > 0 ? `Kirim ulang kode (${resendCooldown}s)` : 'Kirim ulang kode'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={handleBackToLogin}
                          className="text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white font-bold transition-colors py-1 px-2 min-h-[38px]"
                        >
                          Kembali ke Masuk
                        </button>
                      </div>
                    </>
                  )}
                </motion.form>
              </AnimatePresence>
            </div>

            <div className="mt-8 pt-4 border-t border-slate-200/80 dark:border-zinc-800/80 flex items-center justify-center gap-2">
              <span className="text-[10px] text-slate-600 dark:text-zinc-400 font-medium">Dikembangkan oleh</span>
              <div className="bg-white p-1 rounded-lg border border-slate-200/80 shadow-2xs">
                <img
                  src={vigrisLabsLogo}
                  alt="Vigris Labs"
                  className="h-5 w-auto object-contain"
                  onError={(e) => {
                    (e.target as HTMLElement).style.display = 'none';
                  }}
                />
              </div>
            </div>
          </div>
        </motion.div>
      </div>

      <AnimatePresence>
        {(isOAuthLoading || isSessionLoading) && (
          <motion.div
            key="google-auth-overlay"
            data-testid="google-auth-overlay"
            role="status"
            aria-live="polite"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: { duration: shouldReduceMotion ? 0 : 0.2, ease: TAUT_EASE } }}
            exit={{ opacity: 0, transition: { duration: shouldReduceMotion ? 0 : 0.15, ease: TAUT_EASE } }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-50/80 dark:bg-black/70 backdrop-blur-sm p-4"
          >
            <div className="flex flex-col items-center gap-3 rounded-[28px] border border-slate-200/80 dark:border-zinc-800/80 bg-white dark:bg-[#141417] px-8 py-7 shadow-2xl shadow-black/20 text-center max-w-sm w-full">
              <Spinner size="lg" color="success" aria-label="Memuat" />
              <p className="text-sm font-extrabold text-slate-900 dark:text-white">
                {oauthPhase === 'redirecting'
                  ? 'Menghubungkan akun Google Anda...'
                  : oauthPhase === 'finalizing'
                    ? 'Menyelesaikan masuk dengan Google...'
                    : 'Memeriksa sesi Anda...'}
              </p>
              <p className="text-xs font-medium text-slate-600 dark:text-zinc-400">
                {oauthPhase === 'redirecting'
                  ? 'Anda akan diarahkan ke Google untuk memilih akun.'
                  : oauthPhase === 'finalizing'
                    ? 'Menyiapkan dashboard Anda, mohon tunggu sebentar.'
                    : 'Jika sesi Anda masih aktif, Anda akan diarahkan ke dashboard.'}
              </p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
