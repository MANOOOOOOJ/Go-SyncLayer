import { CollaborationDemoSection } from '../components/landing/CollaborationDemoSection';
import { FaqSection } from '../components/landing/FaqSection';
import { FeaturesSection } from '../components/landing/FeaturesSection';
import { FinalCtaSection } from '../components/landing/FinalCtaSection';
import { HeroSection } from '../components/landing/HeroSection';
import { HowItWorksSection } from '../components/landing/HowItWorksSection';
import { SecuritySection } from '../components/landing/SecuritySection';
import { WorkspacePreviewsSection } from '../components/landing/WorkspacePreviewsSection';
import { MarketingLayout } from '../layouts/MarketingLayout';

export function LandingPage() {
  return (
    <MarketingLayout>
      <HeroSection />
      <FeaturesSection />
      <HowItWorksSection />
      <CollaborationDemoSection />
      <WorkspacePreviewsSection />
      <SecuritySection />
      <FaqSection />
      <FinalCtaSection />
    </MarketingLayout>
  );
}
