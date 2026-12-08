import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect } from 'vitest';
import FaqSection from '../components/landing/FaqSection';
import FeatureSection from '../components/landing/FeatureSection';
import WorkflowSection from '../components/landing/WorkflowSection';
import BenefitSection from '../components/landing/BenefitSection';
import CtaSection from '../components/landing/CtaSection';
import LandingPage from '../pages/LandingPage';

describe('Landing Page Motion & Interactivity', () => {
  describe('FaqSection', () => {
    it('toggles FAQ accordion and applies smooth overflow container and rotation transition', () => {
      render(<FaqSection />);

      // The first item is open by default
      const defaultAnswer = screen.getByText(/Rezekify menyediakan layanan dasar secara gratis/i);
      expect(defaultAnswer).toBeInTheDocument();

      // The answer container must have the smooth overflow-hidden motion wrapper
      const motionWrapper = defaultAnswer.closest('.overflow-hidden') as HTMLElement | null;
      expect(motionWrapper).not.toBeNull();
      expect(motionWrapper?.style.height).toBe('');

      // Outer grid-row accordion container uses CSS grid transitions without layout height animation
      const firstGridWrapper = motionWrapper?.parentElement;
      expect(firstGridWrapper).toHaveClass('grid');
      expect(firstGridWrapper).toHaveClass('transition-[grid-template-rows,opacity,visibility]');
      expect(firstGridWrapper).toHaveClass('grid-rows-[1fr]');
      expect(firstGridWrapper).toHaveClass('opacity-100');
      expect(firstGridWrapper).toHaveClass('visible');
      expect(firstGridWrapper).toHaveAttribute('aria-hidden', 'false');

      // Second FAQ is initially closed and invisible to keyboard/assistive tech
      const secondAnswer = screen.getByText(/Kamu dapat menambahkan akun bank dan e-wallet/i);
      const secondGridWrapper = secondAnswer.closest('.overflow-hidden')?.parentElement;
      expect(secondGridWrapper).toHaveClass('grid');
      expect(secondGridWrapper).toHaveClass('grid-rows-[0fr]');
      expect(secondGridWrapper).toHaveClass('opacity-0');
      expect(secondGridWrapper).toHaveClass('invisible');
      expect(secondGridWrapper).toHaveAttribute('aria-hidden', 'true');

      // Icon should have 300ms ease-out rotation transition class
      const iconSpans = screen.getAllByText('+');
      const openIcon = iconSpans[0];
      expect(openIcon).toHaveClass('duration-300');
      expect(openIcon).toHaveClass('ease-out');
      expect(openIcon).toHaveClass('rotate-45');

      // Clicking second FAQ expands it and collapses the first
      const secondQuestionBtn = screen.getByText('Bagaimana cara menghubungkan akun bank atau e-wallet?');
      fireEvent.click(secondQuestionBtn);

      expect(screen.getByText(/Kamu dapat menambahkan akun bank dan e-wallet/i)).toBeInTheDocument();
      expect(secondGridWrapper).toHaveClass('grid-rows-[1fr]');
      expect(secondGridWrapper).toHaveClass('opacity-100');
      expect(secondGridWrapper).toHaveClass('visible');
      expect(secondGridWrapper).toHaveAttribute('aria-hidden', 'false');

      expect(firstGridWrapper).toHaveClass('grid-rows-[0fr]');
      expect(firstGridWrapper).toHaveClass('opacity-0');
      expect(firstGridWrapper).toHaveClass('invisible');
      expect(firstGridWrapper).toHaveAttribute('aria-hidden', 'true');
    });
  });

  describe('LandingPage & FeatureSection GPU/Overflow', () => {
    it('uses overflow-x-clip on LandingPage root instead of overflow-hidden', () => {
      const { container } = render(
        <MemoryRouter>
          <LandingPage />
        </MemoryRouter>
      );

      const rootEl = container.firstElementChild as HTMLElement;
      expect(rootEl).toHaveClass('overflow-x-clip');
      expect(rootEl).not.toHaveClass('overflow-hidden');
    });

    it('uses GPU scale-y-110 transform instead of height hover transitions on FeatureSection cashflow bars', () => {
      render(<FeatureSection />);
      const cashflowHeader = screen.getByText('Cashflow Bulanan');
      const card = cashflowHeader.closest('div')?.parentElement;
      const bars = card?.querySelectorAll('.rounded-t-sm') ?? [];
      expect(bars.length).toBe(5);
      bars.forEach((bar) => {
        expect(bar).toHaveClass('origin-bottom');
        expect(bar).toHaveClass('transition-transform');
        expect(bar).toHaveClass('duration-200');
        expect(bar).toHaveClass('hover:scale-y-110');
        expect(bar.className).not.toMatch(/hover:h-\[/);
      });
    });
  });

  describe('WorkflowSection', () => {
    it('switches active step when step tab is clicked', () => {
      render(<WorkflowSection />);

      expect(screen.getByText('Langkah 1 dari 5')).toBeInTheDocument();

      const step2Btn = screen.getByText('Hubungkan Akun');
      fireEvent.click(step2Btn);

      expect(screen.getByText('Langkah 2 dari 5')).toBeInTheDocument();
      expect(screen.getByText(/Hubungkan berbagai dompet digital/i)).toBeInTheDocument();
    });
  });

  describe('BenefitSection', () => {
    it('switches active benefit tab when clicked', () => {
      render(<BenefitSection />);

      expect(screen.getByText('Fokus Manfaat 01')).toBeInTheDocument();

      const benefit2 = screen.getByText('Kontrol Penuh');
      fireEvent.click(benefit2);

      expect(screen.getByText('Fokus Manfaat 02')).toBeInTheDocument();
      expect(screen.getByText(/Kuasai alur pengeluaran dengan batasan anggaran bulanan/i)).toBeInTheDocument();
    });
  });

  describe('CtaSection', () => {
    it('renders CTA buttons with tactile motion interaction capability', () => {
      render(
        <MemoryRouter>
          <CtaSection />
        </MemoryRouter>
      );

      const ctaBtn = screen.getByRole('button', { name: /Mulai Sekarang/i });
      expect(ctaBtn).toBeInTheDocument();
    });
  });
});
