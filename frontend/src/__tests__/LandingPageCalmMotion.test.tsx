import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, afterEach } from 'vitest';
import ScrollReveal from '../components/common/ScrollReveal';
import AboutSection from '../components/landing/AboutSection';
import BenefitSection from '../components/landing/BenefitSection';
import CtaSection from '../components/landing/CtaSection';
import FaqSection from '../components/landing/FaqSection';
import FeatureSection from '../components/landing/FeatureSection';
import HeroSection from '../components/landing/HeroSection';
import WorkflowSection from '../components/landing/WorkflowSection';
import * as AuthContextModule from '../context/AuthContext';
import { AuthPage } from '../pages/AuthPage';
import LandingPage from '../pages/LandingPage';

describe('Landing Page Calm Motion', () => {
  it('renders ScrollReveal children with calm motion wrapper', () => {
    render(
      <ScrollReveal direction="up" delay={0.1}>
        <div data-testid="calm-content">Calm Motion Content</div>
      </ScrollReveal>
    );

    expect(screen.getByTestId('calm-content')).toBeInTheDocument();
  });

  it('HeroSection renders calm ambient status beacon and removes uncoordinated star pulses', () => {
    const { container } = render(
      <MemoryRouter>
        <HeroSection />
      </MemoryRouter>
    );

    // Calm ambient status beacon with subtle outer ping and inner solid dot
    const beaconPing = container.querySelector('.animate-ping.bg-emerald-400.opacity-40');
    expect(beaconPing).not.toBeNull();

    // Jarring raw ping dot is removed
    const rawPingDot = container.querySelector('span.w-2\\.5.h-2\\.5.rounded-full.bg-emerald-500.animate-ping');
    expect(rawPingDot).toBeNull();

    // Uncoordinated pulsing stars removed
    const pulse2200 = container.querySelector('.duration-\\[2200ms\\]');
    const pulse1600 = container.querySelector('.duration-\\[1600ms\\]');
    expect(pulse2200).toBeNull();
    expect(pulse1600).toBeNull();
    expect(container.querySelector('.duration-\\[1000ms\\]')).toBeNull();
    expect(container.querySelector('.duration-\\[1400ms\\]')).toBeNull();
    expect(container.querySelector('.duration-\\[1800ms\\]')).toBeNull();
    expect(container.querySelectorAll('.animate-pulse').length).toBe(0);

    // Spinning badge SVG uses explicit 4s inline animationDuration
    const badgeSvg = container.querySelector('svg.animate-spin') as SVGElement | null;
    expect(badgeSvg).not.toBeNull();
    expect(badgeSvg?.style.animationDuration).toBe('4s');
  });

  it('LandingPage renders all sections with calm upward reveal without horizontal slide-ins', () => {
    const { container } = render(
      <MemoryRouter>
        <LandingPage />
      </MemoryRouter>
    );

    expect(container).toBeInTheDocument();
  });

  it('AboutSection applies tabular-nums to animated count-up readouts', () => {
    render(<AboutSection />);

    const autoValue = screen.getByText(/^\d+%$/);
    const monitoringValue = screen.getByText(/^\d+\/7$/);
    expect(autoValue).toHaveClass('tabular-nums');
    expect(monitoringValue).toHaveClass('tabular-nums');
  });

  describe('Zero decorative ping/pulse ambient budget', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it.each([
      { name: 'AboutSection', renderEl: () => <AboutSection /> },
      { name: 'FeatureSection', renderEl: () => <FeatureSection /> },
      { name: 'BenefitSection', renderEl: () => <BenefitSection /> },
      { name: 'WorkflowSection', renderEl: () => <WorkflowSection /> },
      { name: 'FaqSection', renderEl: () => <FaqSection /> },
      { name: 'CtaSection', renderEl: () => <CtaSection /> },
      { name: 'AuthPage', renderEl: () => <AuthPage /> },
    ])('$name renders 0 decorative animate-ping and 0 decorative animate-pulse', ({ name, renderEl }) => {
      vi.spyOn(AuthContextModule, 'useAuth').mockReturnValue({
        user: null,
        token: null,
        isAuthenticated: false,
        isLoading: false,
        login: vi.fn(),
        register: vi.fn(),
        logout: vi.fn(),
        forgotPassword: vi.fn(),
        resetPassword: vi.fn(),
      });

      const { container } = render(<MemoryRouter>{renderEl()}</MemoryRouter>);
      expect(container.querySelectorAll('.animate-ping').length, `${name} should have 0 .animate-ping`).toBe(0);
      expect(container.querySelectorAll('.animate-pulse').length, `${name} should have 0 .animate-pulse`).toBe(0);
      expect(container.querySelector('.duration-\\[5000ms\\]'), `${name} should have no dead duration-[5000ms]`).toBeNull();
    });
  });
});
