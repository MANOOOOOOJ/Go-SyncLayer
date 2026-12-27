import { ArrowLeft, CalendarClock } from 'lucide-react';
import { Badge, ButtonLink, Card } from '../components/ui';
import { MarketingLayout } from '../layouts/MarketingLayout';

interface ComingSoonPageProps {
  title: string;
  phase: string;
  description: string;
}

/**
 * Honest route placeholder during Phase 2.
 * Ensures every navigation link resolves cleanly without faking auth, DB, or dashboard features.
 */
export function ComingSoonPage({ title, phase, description }: ComingSoonPageProps) {
  return (
    <MarketingLayout>
      <section className="mx-auto flex max-w-2xl items-center justify-center px-4 py-20 sm:px-6 sm:py-28">
        <Card radius="3xl" className="w-full p-8 text-center shadow-soft sm:p-12">
          <div className="mx-auto mb-5 inline-flex h-14 w-14 items-center justify-center rounded-2xl border border-border-lavender bg-card-tint text-accent-violet">
            <CalendarClock className="h-6 w-6" strokeWidth={1.8} />
          </div>
          <Badge tone="lavender" className="mb-3">
            {phase}
          </Badge>
          <h1 className="text-3xl font-extrabold tracking-[-0.03em] text-ink-primary">{title}</h1>
          <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-ink-secondary sm:text-base">
            {description}
          </p>
          <div className="mt-8 flex justify-center">
            <ButtonLink
              to="/"
              variant="primary"
              size="md"
              leftIcon={<ArrowLeft className="h-4 w-4" />}
            >
              Back to Home
            </ButtonLink>
          </div>
        </Card>
      </section>
    </MarketingLayout>
  );
}
