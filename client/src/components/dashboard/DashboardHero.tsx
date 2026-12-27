import { ArrowRight } from 'lucide-react';
import { HeroIllustration } from '../illustrations/HeroIllustration';
import { Button } from '../ui';

interface DashboardHeroProps {
  onCreateWorkspace: () => void;
}

export function DashboardHero({ onCreateWorkspace }: DashboardHeroProps) {
  return (
    <section className="bg-hero-gradient relative overflow-hidden rounded-[26px] border border-white/80 px-6 py-7 shadow-soft sm:px-8 sm:py-8">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-white/60 ring-inset"
      />
      <div className="relative grid items-center gap-6 md:grid-cols-[1.15fr_0.85fr]">
        <div className="max-w-md">
          <h1 className="text-[28px] leading-[1.12] font-extrabold tracking-[-0.03em] text-ink-primary sm:text-[34px]">
            Create. Collaborate. Innovate.
          </h1>
          <p className="mt-2.5 text-sm leading-relaxed text-ink-secondary sm:text-[15px]">
            A real-time workspace for your ideas, projects and more.
          </p>
          <Button
            variant="primary"
            size="md"
            rightIcon={<ArrowRight className="h-4 w-4" />}
            onClick={onCreateWorkspace}
            className="mt-5"
          >
            Create Workspace
          </Button>
        </div>

        <div className="hidden h-[190px] items-center justify-center overflow-visible md:flex">
          <div className="w-[340px] origin-center scale-[0.68]">
            <HeroIllustration />
          </div>
        </div>
      </div>
    </section>
  );
}
