import '@testing-library/jest-dom';
import { createElement, type ComponentProps } from 'react';
import { vi } from 'vitest';

vi.mock('framer-motion', async (importOriginal) => {
  const actual = await importOriginal<typeof import('framer-motion')>();
  return {
    ...actual,
    AnimatePresence: ({ children }: { children: any }) => children,
    // HeroUI passes async feature loaders (`() => import('@heroui/dom-animation')`) whose
    // uncancelled promises can resolve after Vitest tears down jsdom (`window is not defined`).
    LazyMotion: ({ features, ...props }: ComponentProps<typeof actual.LazyMotion>) =>
      createElement(actual.LazyMotion, {
        ...props,
        features: typeof features === 'function' ? actual.domMax : features,
      }),
  };
});

if (typeof window !== 'undefined') {
  if (!window.IntersectionObserver) {
    class MockIntersectionObserver implements IntersectionObserver {
      readonly root: Element | Document | null = null;
      readonly rootMargin: string = '';
      readonly thresholds: ReadonlyArray<number> = [];
      disconnect() {}
      observe() {}
      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }
      unobserve() {}
    }
    Object.defineProperty(window, 'IntersectionObserver', {
      writable: true,
      configurable: true,
      value: MockIntersectionObserver,
    });
    Object.defineProperty(global, 'IntersectionObserver', {
      writable: true,
      configurable: true,
      value: MockIntersectionObserver,
    });
  }
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
  if (!window.URL.createObjectURL) {
    window.URL.createObjectURL = vi.fn((file: File | Blob) => `blob:mock-url-${(file as any).name || 'file'}`);
  }
  if (!window.URL.revokeObjectURL) {
    window.URL.revokeObjectURL = vi.fn();
  }
}

