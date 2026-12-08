import { useEffect, useRef, useState, ReactNode } from 'react';

interface ScrollRevealProps {
  children: ReactNode;
  delay?: number;
  direction?: 'up' | 'down' | 'left' | 'right' | 'none';
  className?: string;
}

function prefersReducedMotionQuery(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export default function ScrollReveal({
  children,
  delay = 0,
  direction = 'up',
  className = '',
}: ScrollRevealProps) {
  const [isVisible, setIsVisible] = useState(prefersReducedMotionQuery);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(prefersReducedMotionQuery);
  const domRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }

    const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    const matches = Boolean(mediaQuery?.matches);
    setPrefersReducedMotion(matches);
    if (matches) setIsVisible(true);

    const handleChange = (event: MediaQueryListEvent) => {
      setPrefersReducedMotion(event.matches);
      if (event.matches) setIsVisible(true);
    };

    if (typeof mediaQuery?.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleChange);
      return () => mediaQuery.removeEventListener('change', handleChange);
    }

    if (typeof mediaQuery?.addListener === 'function') {
      mediaQuery.addListener(handleChange);
      return () => mediaQuery.removeListener(handleChange);
    }
  }, []);

  useEffect(() => {
    if (prefersReducedMotion) {
      setIsVisible(true);
      return;
    }

    if (typeof window === 'undefined' || !('IntersectionObserver' in window)) {
      setIsVisible(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            setIsVisible(true);
            if (domRef.current) observer.unobserve(domRef.current);
          }
        });
      },
      { rootMargin: '-40px' }
    );

    const current = domRef.current;
    if (current) observer.observe(current);

    return () => {
      if (current) observer.unobserve(current);
    };
  }, [prefersReducedMotion]);

  const shown = isVisible || prefersReducedMotion || direction === 'none';

  const getTransform = () => {
    if (shown) return 'translate3d(0, 0, 0)';
    switch (direction) {
      case 'up':
        return 'translate3d(0, 16px, 0)';
      case 'down':
        return 'translate3d(0, -16px, 0)';
      case 'left':
        return 'translate3d(-16px, 0, 0)';
      case 'right':
        return 'translate3d(16px, 0, 0)';
      default:
        return 'translate3d(0, 16px, 0)';
    }
  };

  return (
    <div
      ref={domRef}
      className={className}
      style={{
        opacity: shown ? 1 : 0,
        transform: getTransform(),
        transitionProperty: prefersReducedMotion ? 'opacity' : 'opacity, transform',
        transitionDuration: prefersReducedMotion ? '150ms' : '550ms',
        transitionDelay: prefersReducedMotion ? '0s' : `${delay}s`,
        transitionTimingFunction: 'cubic-bezier(0.16, 1, 0.3, 1)',
        willChange: prefersReducedMotion || shown ? 'auto' : 'opacity, transform',
      }}
    >
      {children}
    </div>
  );
}
