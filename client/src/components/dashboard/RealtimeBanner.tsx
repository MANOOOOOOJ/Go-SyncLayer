import { ArrowRight } from 'lucide-react';
import ctaStarRibbon from '../../assets/cta-star-ribbon.jpg';
import { SAMPLE_REALTIME_AVATARS } from '../../data/sampleDashboardData';
import { AvatarGroup, ButtonLink } from '../ui';

export function RealtimeBanner() {
  return (
    <section className="bg-cta-gradient relative overflow-hidden rounded-[26px] border border-white/80 px-6 py-6 shadow-soft sm:px-8 sm:py-7">
      <img
        src={ctaStarRibbon}
        alt=""
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 right-0 hidden h-full w-auto max-w-[68%] object-cover object-right opacity-95 sm:block"
        style={{
          maskImage: 'linear-gradient(to right, transparent 0%, black 34%, black 100%)',
          WebkitMaskImage: 'linear-gradient(to right, transparent 0%, black 34%, black 100%)',
        }}
      />

      <div className="relative z-10 flex flex-col items-start justify-between gap-5 sm:flex-row sm:items-center">
        <div className="max-w-sm">
          <h2 className="text-xl font-extrabold tracking-[-0.025em] text-ink-primary sm:text-[22px]">
            Work Together in Real-Time
          </h2>
          <p className="mt-1.5 text-sm leading-relaxed text-ink-secondary">
            Share, edit and brainstorm with your team from anywhere in the world.
          </p>
          <ButtonLink
            to="/explore"
            variant="primary"
            size="sm"
            rightIcon={<ArrowRight className="h-3.5 w-3.5" />}
            className="mt-4"
          >
            Learn More
          </ButtonLink>
        </div>

        <div className="flex flex-col items-start gap-1.5 sm:mr-24 sm:items-center lg:mr-32">
          <span className="text-xs font-semibold text-ink-secondary italic">5 online (sample)</span>
          <AvatarGroup members={SAMPLE_REALTIME_AVATARS} max={4} size="md" />
        </div>
      </div>
    </section>
  );
}
