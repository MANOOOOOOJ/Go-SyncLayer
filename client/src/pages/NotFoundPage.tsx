import { ArrowLeft, Compass } from 'lucide-react';
import { Badge, ButtonLink, Card } from '../components/ui';
import { MarketingLayout } from '../layouts/MarketingLayout';

export function NotFoundPage() {
  return (
    <MarketingLayout>
      <section className="mx-auto flex max-w-2xl items-center justify-center px-4 py-20 sm:px-6 sm:py-28">
        <Card radius="3xl" className="w-full p-8 text-center shadow-soft sm:p-12">
          <Badge tone="pink" className="mb-4">
            404 · Not Found
          </Badge>
          <h1 className="text-3xl font-extrabold tracking-[-0.03em] text-ink-primary sm:text-4xl">
            This layer isn&apos;t here
          </h1>
          <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-ink-secondary sm:text-base">
            The page you&apos;re looking for may have moved or hasn&apos;t been built yet. Head
            back home to keep exploring SyncLayer.
          </p>
          <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <ButtonLink
              to="/"
              variant="primary"
              size="md"
              leftIcon={<ArrowLeft className="h-4 w-4" />}
            >
              Back to Home
            </ButtonLink>
            <ButtonLink
              to="/explore"
              variant="secondary"
              size="md"
              leftIcon={<Compass className="h-4 w-4 text-accent-violet" />}
            >
              Explore Roadmap
            </ButtonLink>
          </div>
        </Card>
      </section>
    </MarketingLayout>
  );
}
