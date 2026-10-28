import React from 'react';
import Navbar from '../components/landing/Navbar';
import HeroSection from '../components/landing/HeroSection';
import ScrollReveal from '../components/common/ScrollReveal';

const AboutSection = React.lazy(() => import('../components/landing/AboutSection'));
const FeaturesSection = React.lazy(() => import('../components/landing/FeatureSection'));
const BenefitsSection = React.lazy(() => import('../components/landing/BenefitSection'));
const HowItWorksSection = React.lazy(() => import('../components/landing/WorkflowSection'));
const FaqSection = React.lazy(() => import('../components/landing/FaqSection'));
const CtaSection = React.lazy(() => import('../components/landing/CtaSection'));
const FooterSection = React.lazy(() => import('../components/landing/FooterSection'));

export default function LandingPage() {
  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#0c0c0e] text-slate-900 dark:text-white transition-colors duration-300 overflow-hidden">
      <Navbar />

      <main>
        <HeroSection />

        <React.Suspense fallback={null}>
          <ScrollReveal direction="up" delay={0.1}>
            <AboutSection />
          </ScrollReveal>

          <ScrollReveal direction="up" delay={0.1}>
            <FeaturesSection />
          </ScrollReveal>

          <ScrollReveal direction="up" delay={0.1}>
            <BenefitsSection />
          </ScrollReveal>

          <ScrollReveal direction="up" delay={0.1}>
            <HowItWorksSection />
          </ScrollReveal>

          <ScrollReveal direction="up" delay={0.1}>
            <FaqSection />
          </ScrollReveal>

          <ScrollReveal direction="none" delay={0.1}>
            <CtaSection />
          </ScrollReveal>
        </React.Suspense>
      </main>

      <React.Suspense fallback={null}>
        <ScrollReveal direction="up" delay={0.1}>
          <FooterSection />
        </ScrollReveal>
      </React.Suspense>
    </div>
  );
}