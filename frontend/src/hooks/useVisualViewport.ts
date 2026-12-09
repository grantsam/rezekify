import { useEffect, useState } from 'react';

export interface VisualViewportState {
  height: number;
  offsetTop: number;
  isKeyboardOpen: boolean;
}

const KEYBOARD_OPEN_THRESHOLD_PX = 120;

function readVisualViewport(): VisualViewportState {
  if (typeof window === 'undefined') {
    return { height: 0, offsetTop: 0, isKeyboardOpen: false };
  }

  const vv = window.visualViewport;
  if (!vv) {
    return {
      height: window.innerHeight,
      offsetTop: 0,
      isKeyboardOpen: false,
    };
  }

  return {
    height: vv.height,
    offsetTop: vv.offsetTop,
    isKeyboardOpen: window.innerHeight - vv.height > KEYBOARD_OPEN_THRESHOLD_PX,
  };
}

function syncVisualViewportCssVars(height: number, offsetTop: number): void {
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty('--vvh', `${height}px`);
  rootStyle.setProperty('--vvt', `${offsetTop}px`);
}

function scrollFocusedDialogControlIntoView(): void {
  const active = document.activeElement as HTMLElement | null;
  if (
    active &&
    (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT') &&
    active.closest?.('[role="dialog"]')
  ) {
    active.scrollIntoView?.({ block: 'nearest' });
  }
}

/**
 * Tracks mobile visual viewport geometry so fixed overlays adapt cleanly when
 * the software keyboard opens, and optionally syncs `--vvh` / `--vvt` on `:root`.
 */
export function useVisualViewport(syncCssVars = false): VisualViewportState {
  const [viewport, setViewport] = useState<VisualViewportState>(() => readVisualViewport());

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const vv = window.visualViewport;

    const update = () => {
      const next = readVisualViewport();
      setViewport((prev) =>
        prev.height === next.height &&
        prev.offsetTop === next.offsetTop &&
        prev.isKeyboardOpen === next.isKeyboardOpen
          ? prev
          : next
      );
      if (syncCssVars && vv) {
        syncVisualViewportCssVars(next.height, next.offsetTop);
      }
    };

    const handleResize = () => {
      update();
      scrollFocusedDialogControlIntoView();
    };

    update();

    if (!vv) return;

    vv.addEventListener('resize', handleResize);
    vv.addEventListener('scroll', update);

    return () => {
      vv.removeEventListener('resize', handleResize);
      vv.removeEventListener('scroll', update);
      if (syncCssVars) {
        document.documentElement.style.removeProperty('--vvh');
        document.documentElement.style.removeProperty('--vvt');
      }
    };
  }, [syncCssVars]);

  return viewport;
}
