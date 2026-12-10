import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';

export type ToastType = 'success' | 'error' | 'info';

export interface ToastInput {
  type: ToastType;
  message: string;
}

export interface ToastContextValue {
  showToast: (toast: ToastInput) => void;
}

interface ToastItem extends ToastInput {
  id: string;
}

const AUTO_DISMISS_MS = 4000;

const DEFAULT_TOAST_CONTEXT: ToastContextValue = {
  showToast: () => {},
};

const ToastContext = createContext<ToastContextValue>(DEFAULT_TOAST_CONTEXT);

const TOAST_STYLES: Record<ToastType, string> = {
  success:
    'bg-white/95 dark:bg-[#141417]/95 border-emerald-500/30 text-emerald-700 dark:text-emerald-300',
  error:
    'bg-white/95 dark:bg-[#141417]/95 border-rose-500/30 text-rose-700 dark:text-rose-300',
  info:
    'bg-white/95 dark:bg-[#141417]/95 border-teal-500/30 text-teal-700 dark:text-teal-300',
};

const TOAST_ICONS: Record<ToastType, React.FC<{ className?: string }>> = {
  success: CheckCircle2,
  error: AlertCircle,
  info: Info,
};

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const counterRef = useRef(0);

  const dismissToast = useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const showToast = useCallback(
    ({ type, message }: ToastInput) => {
      const id = `toast-${Date.now()}-${++counterRef.current}`;
      setToasts((prev) => [...prev, { id, type, message }]);
      const timer = setTimeout(() => {
        timersRef.current.delete(id);
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }, AUTO_DISMISS_MS);
      timersRef.current.set(id, timer);
    },
    []
  );

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    };
  }, []);

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
      <div
        aria-live="polite"
        data-testid="toast-viewport"
        className="fixed bottom-20 md:bottom-6 right-4 left-4 sm:left-auto z-[100] flex flex-col gap-2 sm:max-w-sm w-auto sm:w-full pointer-events-none"
      >
        {toasts.map((toast) => {
          const Icon = TOAST_ICONS[toast.type];
          return (
            <div
              key={toast.id}
              role={toast.type === 'error' ? 'alert' : 'status'}
              aria-live={toast.type === 'error' ? 'assertive' : 'polite'}
              className={`pointer-events-auto rounded-2xl border backdrop-blur-xl shadow-xl shadow-black/10 p-3.5 flex items-start gap-3 text-xs sm:text-sm font-semibold ${TOAST_STYLES[toast.type]}`}
            >
              <Icon className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <p className="flex-1 leading-snug text-slate-800 dark:text-zinc-100">{toast.message}</p>
              <button
                type="button"
                onClick={() => dismissToast(toast.id)}
                aria-label="Tutup notifikasi"
                className="min-w-[38px] min-h-[38px] -my-1.5 -mr-1.5 flex items-center justify-center rounded-xl text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-white transition-colors shrink-0 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
};

export function useToast(): ToastContextValue {
  return useContext(ToastContext);
}
