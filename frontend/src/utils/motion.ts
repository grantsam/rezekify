import { useRef, useState } from 'react';

export const TAUT_EASE = [0.16, 1, 0.3, 1] as const;

export const TAUT_TRANSITION = {
  duration: 0.2,
  ease: TAUT_EASE,
} as const;

export const PILL_SPRING = {
  type: 'spring',
  stiffness: 520,
  damping: 40,
  mass: 0.8,
} as const;

/**
 * Shared motion transitions & props for HeroUI Modals & Popups.
 * Taut & Presisi temperament: 220ms entrance, faster 140ms exit, zero overshoot.
 */
export const MODAL_MOTION_PROPS = {
  variants: {
    enter: {
      scale: 1,
      y: 0,
      opacity: 1,
      transition: {
        duration: 0.22,
        ease: TAUT_EASE,
      },
    },
    exit: {
      scale: 0.95,
      y: 8,
      opacity: 0,
      transition: {
        duration: 0.14,
        ease: TAUT_EASE,
      },
    },
  },
};

/**
 * Tracks whether an overlay has ever been opened so it stays lazily unmounted
 * until first open, then stays mounted for its exit transition.
 */
export function useHasBeenOpened(isOpen: boolean): boolean {
  const [hasOpened, setHasOpened] = useState(isOpen);
  if (isOpen && !hasOpened) {
    setHasOpened(true);
  }
  return isOpen || hasOpened;
}

/**
 * Latches the latest value while open so modal content does not flash empty
 * during exit transitions when the caller clears the selected item on close.
 */
export function useLatchedValue<T>(
  value: T | null | undefined,
  isOpen: boolean
): T | null | undefined {
  const latchedRef = useRef<T | null | undefined>(value);
  if (isOpen) {
    latchedRef.current = value;
  }
  return isOpen ? value : latchedRef.current;
}
