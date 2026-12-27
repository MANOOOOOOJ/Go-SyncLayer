import { motion } from 'framer-motion';
import { ArrowRight, Compass, Sparkles } from 'lucide-react';
import { HeroIllustration } from '../illustrations/HeroIllustration';
import { Badge, ButtonLink } from '../ui';

export function HeroSection() {
  return (
    <section className="mx-auto max-w-6xl px-4 pt-8 pb-12 sm:px-6 sm:pt-12 sm:pb-16 lg:px-8">
      <motion.div
        initial={{ opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45, ease: 'easeOut' }}
        className="bg-hero-gradient relative overflow-hidden rounded-[28px] border border-white/80 px-6 py-10 shadow-soft sm:rounded-[34px] sm:px-10 sm:py-14 lg:px-14 lg:py-16"
      >
        {/* Subtle inner specular edge */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-white/60 ring-inset"
        />

        <div className="relative grid items-center gap-10 lg:grid-cols-[1.08fr_0.92fr] lg:gap-8">
          <div className="max-w-xl">
            <Badge tone="neutral" className="border-white/80 bg-white/68 backdrop-blur-sm">
              <Sparkles className="h-3.5 w-3.5 text-accent-pink" />
              <span>SyncLayer · Work together. Stay in sync.</span>
            </Badge>

            <h1 className="mt-5 text-[40px] leading-[1.06] font-extrabold tracking-[-0.035em] text-ink-primary sm:text-[54px] lg:text-[58px]">
              Create. Collaborate. Innovate.
            </h1>

            <p className="mt-4 max-w-lg text-[16px] leading-relaxed text-ink-secondary sm:text-[18px]">
              One shared space for your team&apos;s ideas, projects and creativity.
            </p>

            <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:items-center">
              <ButtonLink
                to="/signup"
                variant="primary"
                size="lg"
                rightIcon={<ArrowRight className="h-4 w-4" />}
              >
                Get Started
              </ButtonLink>
              <ButtonLink
                to="/explore"
                variant="secondary"
                size="lg"
                leftIcon={<Compass className="h-4 w-4 text-accent-violet" />}
              >
                Explore Workspace
              </ButtonLink>
            </div>

            <div className="mt-7 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs font-medium text-ink-secondary">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-status-online" aria-hidden="true" />
                Room-based real-time architecture
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-accent-lavender" aria-hidden="true" />
                Role-based workspace permissions
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-accent-sky" aria-hidden="true" />
                MIT-licensed Konva canvas engine
              </span>
            </div>
          </div>

          <div className="relative">
            <HeroIllustration />
          </div>
        </div>
      </motion.div>
    </section>
  );
}
