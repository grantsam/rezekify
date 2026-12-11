import { MODAL_MOTION_PROPS } from './motion';

export type ModalSlot =
  | 'wrapper'
  | 'base'
  | 'backdrop'
  | 'header'
  | 'body'
  | 'footer'
  | 'closeButton';

export const APP_MODAL_PROPS = {
  backdrop: 'blur' as const,
  isDismissable: false,
  scrollBehavior: 'inside' as const,
  placement: 'center' as const,
  motionProps: MODAL_MOTION_PROPS,
};

const DEFAULT_MODAL_CLASS_NAMES: Record<ModalSlot, string> = {
  wrapper:
    'fixed left-0 right-0 top-[var(--vvt,0px)] bottom-auto z-50 flex w-full max-w-full h-[var(--vvh,100dvh)] items-center justify-center p-3 sm:p-4 overflow-hidden',
  base:
    'w-full mx-0 my-0 sm:mx-0 sm:my-0 max-h-[calc(var(--vvh,100dvh)-1.5rem)] sm:max-h-[min(90dvh,calc(var(--vvh,100dvh)-3rem))] overflow-hidden flex flex-col',
  backdrop: 'bg-black/60 backdrop-blur-md pointer-events-none',
  // Reserve must clear the absolute close button (40px wide at end-3 = 52px,
  // 36px on sm) with a gap, so right-aligned header content (icons, status)
  // never sits beside or underneath the X. pr-12 (48px) underlapped it.
  header: 'shrink-0 pr-16',
  body: 'flex-1 min-h-0 overflow-y-auto overscroll-contain',
  footer: 'shrink-0 flex-wrap gap-2',
  closeButton:
    'top-3 end-3 z-20 min-w-[40px] min-h-[40px] sm:min-w-[36px] sm:min-h-[36px] flex items-center justify-center rounded-xl bg-slate-100/80 dark:bg-zinc-800/80 text-slate-600 dark:text-zinc-300 hover:bg-slate-200 dark:hover:bg-zinc-700 hover:text-slate-900 dark:hover:text-white active:scale-95 transition-colors',
};

/**
 * Merges shared responsive and viewport-safe modal slot defaults with per-modal overrides.
 */
export function mergeModalClassNames(
  overrides?: Partial<Record<ModalSlot, string>>
): Record<ModalSlot, string> {
  if (!overrides) {
    return { ...DEFAULT_MODAL_CLASS_NAMES };
  }

  return {
    wrapper: [DEFAULT_MODAL_CLASS_NAMES.wrapper, overrides.wrapper].filter(Boolean).join(' '),
    base: [DEFAULT_MODAL_CLASS_NAMES.base, overrides.base].filter(Boolean).join(' '),
    backdrop: [DEFAULT_MODAL_CLASS_NAMES.backdrop, overrides.backdrop].filter(Boolean).join(' '),
    header: [DEFAULT_MODAL_CLASS_NAMES.header, overrides.header].filter(Boolean).join(' '),
    body: [DEFAULT_MODAL_CLASS_NAMES.body, overrides.body].filter(Boolean).join(' '),
    footer: [DEFAULT_MODAL_CLASS_NAMES.footer, overrides.footer].filter(Boolean).join(' '),
    closeButton: [DEFAULT_MODAL_CLASS_NAMES.closeButton, overrides.closeButton].filter(Boolean).join(' '),
  };
}
