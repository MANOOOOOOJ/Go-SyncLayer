import { ArrowRight } from 'lucide-react';
import { ButtonLink } from '../ui';

export function FinalCtaSection() {
  return (
    <section className="mx-auto max-w-6xl px-4 pt-6 pb-8 sm:px-6 lg:px-8">
      <div className="bg-hero-gradient rounded-[32px] border border-white/80 px-6 py-12 text-center shadow-soft sm:px-12 sm:py-16">
        <h2 className="mx-auto max-w-2xl text-3xl font-extrabold tracking-[-0.03em] text-ink-primary sm:text-4xl">
          Ready to build in sync?
        </h2>
        <p className="mx-auto mt-3 max-w-lg text-[15px] leading-relaxed text-ink-secondary sm:text-base">
          Explore the SyncLayer roadmap and workspace system built for fast, calm team
          collaboration.
        </p>
        <div className="mt-7 flex flex-col items-center justify-center gap-3 sm:flex-row">
          <ButtonLink
            to="/signup"
            variant="primary"
            size="lg"
            rightIcon={<ArrowRight className="h-4 w-4" />}
          >
            Get Started
          </ButtonLink>
          <ButtonLink to="/dashboard" variant="secondary" size="lg">
            Preview Dashboard Route
          </ButtonLink>
        </div>
      </div>
    </section>
  );
}
