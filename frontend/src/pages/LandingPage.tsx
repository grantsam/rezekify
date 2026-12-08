import React from 'react';
import Navbar from '../components/landing/Navbar';
import HeroSection from '../components/landing/HeroSection';
import AboutSection from '../components/landing/AboutSection';
import FeaturesSection from '../components/landing/FeatureSection';
import FooterSection from '../components/landing/FooterSection';
import ScrollReveal from '../components/common/ScrollReveal';

// Heavy sections that import framer-motion are code-split
const BenefitsSection = React.lazy(() => import('../components/landing/BenefitSection'));
const HowItWorksSection = React.lazy(() => import('../components/landing/WorkflowSection'));
const FaqSection = React.lazy(() => import('../components/landing/FaqSection'));
const CtaSection = React.lazy(() => import('../components/landing/CtaSection'));

export default function LandingPage() {
  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#0c0c0e] text-slate-900 dark:text-white transition-colors duration-300 overflow-x-clip">
      <Navbar />

      <main>
        <HeroSection />

        <ScrollReveal direction="up" delay={0.1}>
          <AboutSection />
        </ScrollReveal>

        <ScrollReveal direction="up" delay={0.1}>
          <FeaturesSection />
        </ScrollReveal>

        <ScrollReveal direction="up" delay={0.1}>
          <React.Suspense fallback={<div className="min-h-[240px]" aria-hidden="true" />}>
            <BenefitsSection />
          </React.Suspense>
        </ScrollReveal>

        <ScrollReveal direction="up" delay={0.1}>
          <React.Suspense fallback={<div className="min-h-[240px]" aria-hidden="true" />}>
            <HowItWorksSection />
          </React.Suspense>
        </ScrollReveal>

        <ScrollReveal direction="up" delay={0.1}>
          <React.Suspense fallback={<div className="min-h-[240px]" aria-hidden="true" />}>
            <FaqSection />
          </React.Suspense>
        </ScrollReveal>

        <ScrollReveal direction="none" delay={0.1}>
          <React.Suspense fallback={<div className="min-h-[240px]" aria-hidden="true" />}>
            <CtaSection />
          </React.Suspense>
        </ScrollReveal>
      </main>

      <ScrollReveal direction="up" delay={0.1}>
        <FooterSection />
      </ScrollReveal>
    </div>
  );
}
