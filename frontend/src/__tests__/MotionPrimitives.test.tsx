import fs from 'node:fs';
import path from 'node:path';
import { useContext } from 'react';
import { render, screen } from '@testing-library/react';
import { MotionConfigContext } from 'framer-motion';
import { describe, it, expect, vi, afterEach } from 'vitest';
import HeroUIWrapper from '../components/HeroUIWrapper';
import ScrollReveal from '../components/common/ScrollReveal';
import {
  TAUT_EASE,
  TAUT_TRANSITION,
  PILL_SPRING,
  MODAL_MOTION_PROPS,
  useHasBeenOpened,
  useLatchedValue,
} from '../utils/motion';

function HasBeenOpenedProbe({ isOpen }: { isOpen: boolean }) {
  const hasBeenOpened = useHasBeenOpened(isOpen);
  return <span data-testid="opened-state">{String(hasBeenOpened)}</span>;
}

interface Item {
  id: string;
  label: string;
}

function LatchedValueProbe({
  value,
  isOpen,
}: {
  value: Item | null | undefined;
  isOpen: boolean;
}) {
  const latched = useLatchedValue(value, isOpen);
  return <span data-testid="latched-state">{latched ? latched.label : 'null'}</span>;
}

function MotionConfigProbe() {
  const config = useContext(MotionConfigContext);
  return <span data-testid="reduced-motion-config">{config.reducedMotion ?? 'unset'}</span>;
}

describe('MotionPrimitives', () => {
  const originalMatchMedia = window.matchMedia;
  const originalIntersectionObserver = window.IntersectionObserver;

  afterEach(() => {
    window.matchMedia = originalMatchMedia;
    window.IntersectionObserver = originalIntersectionObserver;
    vi.restoreAllMocks();
  });

  describe('shared motion constants', () => {
    it('exports Taut & Presisi constants and modal motion props', () => {
      expect(TAUT_EASE).toEqual([0.16, 1, 0.3, 1]);
      expect(TAUT_TRANSITION).toEqual({ duration: 0.2, ease: TAUT_EASE });
      expect(PILL_SPRING).toEqual({
        type: 'spring',
        stiffness: 520,
        damping: 40,
        mass: 0.8,
      });
      expect(MODAL_MOTION_PROPS.variants.enter.transition).toEqual({
        duration: 0.22,
        ease: TAUT_EASE,
      });
      expect(MODAL_MOTION_PROPS.variants.exit.transition).toEqual({
        duration: 0.14,
        ease: TAUT_EASE,
      });
    });
  });

  describe('useHasBeenOpened', () => {
    it('returns false initially when closed, flips to true on open, and stays true after close', () => {
      const { rerender } = render(<HasBeenOpenedProbe isOpen={false} />);
      expect(screen.getByTestId('opened-state')).toHaveTextContent('false');

      rerender(<HasBeenOpenedProbe isOpen={true} />);
      expect(screen.getByTestId('opened-state')).toHaveTextContent('true');

      rerender(<HasBeenOpenedProbe isOpen={false} />);
      expect(screen.getByTestId('opened-state')).toHaveTextContent('true');
    });

    it('returns true immediately when initially open', () => {
      render(<HasBeenOpenedProbe isOpen={true} />);
      expect(screen.getByTestId('opened-state')).toHaveTextContent('true');
    });
  });

  describe('useLatchedValue', () => {
    const first: Item = { id: '1', label: 'Vault A' };
    const second: Item = { id: '2', label: 'Vault B' };

    it('latches last entity on close, updates on reopen, and clears when open with null', () => {
      const { rerender } = render(<LatchedValueProbe value={first} isOpen={true} />);
      expect(screen.getByTestId('latched-state')).toHaveTextContent('Vault A');

      rerender(<LatchedValueProbe value={null} isOpen={false} />);
      expect(screen.getByTestId('latched-state')).toHaveTextContent('Vault A');

      rerender(<LatchedValueProbe value={second} isOpen={true} />);
      expect(screen.getByTestId('latched-state')).toHaveTextContent('Vault B');

      rerender(<LatchedValueProbe value={null} isOpen={true} />);
      expect(screen.getByTestId('latched-state')).toHaveTextContent('null');
    });
  });

  describe('ScrollReveal reduced motion', () => {
    it('collapses spatial transform to translate3d(0, 0, 0) and uses 150ms transitionDuration when reduced motion is preferred', () => {
      window.matchMedia = vi.fn().mockImplementation((query: string) => ({
        matches: query === '(prefers-reduced-motion: reduce)',
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }));

      const { container } = render(
        <ScrollReveal direction="up" delay={0.2}>
          <span>Reduced Motion Child</span>
        </ScrollReveal>
      );

      const wrapper = container.firstElementChild as HTMLElement;
      expect(wrapper.style.transform).toBe('translate3d(0, 0, 0)');
      expect(wrapper.style.transitionDuration).toBe('150ms');
    });

    it('uses directional offset before intersection when reduced motion is not preferred', () => {
      const { container } = render(
        <ScrollReveal direction="up">
          <span>Standard Motion Child</span>
        </ScrollReveal>
      );

      const wrapper = container.firstElementChild as HTMLElement;
      expect(wrapper.style.transform).toBe('translate3d(0, 16px, 0)');
      expect(wrapper.style.transitionDuration).toBe('550ms');
    });

    it('keeps ScrollReveal content immediately visible (opacity: 1) under prefers-reduced-motion before IntersectionObserver triggers', () => {
      window.matchMedia = vi.fn().mockImplementation((query: string) => ({
        matches: query === '(prefers-reduced-motion: reduce)',
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }));

      const observeMock = vi.fn();
      class NonTriggeringObserver {
        observe = observeMock;
        unobserve = vi.fn();
        disconnect = vi.fn();
        takeRecords = () => [];
        root = null;
        rootMargin = '';
        thresholds = [];
      }
      window.IntersectionObserver = NonTriggeringObserver as unknown as typeof IntersectionObserver;

      const { container } = render(
        <ScrollReveal direction="up" delay={0.2}>
          <span>Section Body</span>
        </ScrollReveal>
      );

      const wrapper = container.firstElementChild as HTMLElement;
      expect(wrapper.style.opacity).toBe('1');
      expect(wrapper.style.transform).toBe('translate3d(0, 0, 0)');
      expect(wrapper.style.transitionDuration).toBe('150ms');
      expect(wrapper.style.transitionDelay).toBe('0s');
    });
  });

  describe('index.css motion utilities and reduced motion rules', () => {
    it('defines animate-fade-in keyframes and preserves opacity/color transitions inside prefers-reduced-motion CSS rule', () => {
      const css = fs.readFileSync(path.resolve(__dirname, '../index.css'), 'utf-8');
      expect(css).toContain('@keyframes fade-in');
      expect(css).toContain('.animate-fade-in');
      expect(css).not.toMatch(/transition-duration:\s*0\.01ms\s*!important/);
    });
  });

  describe('HeroUIWrapper', () => {
    it('wraps children in MotionConfig with reducedMotion="user"', () => {
      render(
        <HeroUIWrapper>
          <MotionConfigProbe />
        </HeroUIWrapper>
      );

      expect(screen.getByTestId('reduced-motion-config')).toHaveTextContent('user');
    });
  });
});
