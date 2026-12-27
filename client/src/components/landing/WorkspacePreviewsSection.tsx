import { ArrowRight, MoreHorizontal } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { WorkspaceCoverKey, WorkspaceVisibility } from '@synclayer/shared';
import ctaStarRibbon from '../../assets/cta-star-ribbon.jpg';
import { AvatarGroup, ButtonLink, Card, SectionHeading, WorkspaceCover } from '../ui';

interface WorkspacePreviewItem {
  name: string;
  meta: string;
  coverKey: WorkspaceCoverKey;
  visibility: WorkspaceVisibility;
}

const SAMPLE_WORKSPACES: readonly WorkspacePreviewItem[] = [
  { name: 'Design Lab', meta: '3 members · Sample preview', coverKey: 'design-pink', visibility: 'TEAM' },
  { name: 'Project Alpha', meta: 'Private · Sample preview', coverKey: 'alpha-sky', visibility: 'PRIVATE' },
  { name: 'Study Group', meta: '5 members · Sample preview', coverKey: 'study-lavender', visibility: 'TEAM' },
  { name: 'Creative Board', meta: 'Public · Sample preview', coverKey: 'creative-ice', visibility: 'PUBLIC' },
];

const TEAM_AVATARS = [
  { id: '1', name: 'Aarav Patel', tone: 'sky' as const },
  { id: '2', name: 'Diya Sharma', tone: 'pink' as const },
  { id: '3', name: 'Rohan Mehta', tone: 'lavender' as const },
  { id: '4', name: 'Maya Nair', tone: 'mint' as const },
  { id: '5', name: 'Kabir Das', tone: 'peach' as const },
];

export function WorkspacePreviewsSection() {
  return (
    <section className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20 lg:px-8">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <SectionHeading
          align="left"
          eyebrow="Workspace Previews"
          eyebrowTone="lavender"
          title="Spaces designed for focus"
          subtitle="Preview the calm visual language coming to your SyncLayer dashboard in Phase 3."
        />
        <Link
          to="/explore"
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-ink-primary transition-colors hover:text-accent-violet"
        >
          <span>View all</span>
          <ArrowRight className="h-4 w-4" />
        </Link>
      </div>

      <div className="mt-9 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        {SAMPLE_WORKSPACES.map((ws) => (
          <Card key={ws.name} interactive className="group p-3">
            <WorkspaceCover
              coverKey={ws.coverKey}
              visibility={ws.visibility}
              alt={`${ws.name} pastel cover preview`}
            />
            <div className="flex items-start justify-between gap-2 px-1 pt-3.5 pb-1">
              <div className="min-w-0">
                <h3 className="truncate text-[15px] font-bold text-ink-primary">{ws.name}</h3>
                <p className="mt-0.5 truncate text-xs text-ink-muted">{ws.meta}</p>
              </div>
              <span
                aria-hidden="true"
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-ink-muted"
              >
                <MoreHorizontal className="h-4 w-4" />
              </span>
            </div>
          </Card>
        ))}
      </div>

      {/* Reference-inspired bottom collaboration banner featuring generated 3D star artwork */}
      <div className="bg-cta-gradient relative mt-8 overflow-hidden rounded-3xl border border-white/80 px-6 py-8 shadow-soft sm:px-9 sm:py-10">
        <img
          src={ctaStarRibbon}
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-0 hidden h-full w-auto max-w-[68%] object-cover object-right opacity-95 sm:block"
          style={{
            maskImage: 'linear-gradient(to right, transparent 0%, black 32%, black 100%)',
            WebkitMaskImage: 'linear-gradient(to right, transparent 0%, black 32%, black 100%)',
          }}
        />

        <div className="relative z-10 flex flex-col items-start justify-between gap-6 sm:flex-row sm:items-center">
          <div className="max-w-md">
            <h3 className="text-2xl font-extrabold tracking-[-0.025em] text-ink-primary">
              Work Together in Real-Time
            </h3>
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

          <div className="flex flex-col items-start gap-1.5 sm:mr-28 sm:items-center lg:mr-44">
            <span className="text-xs font-semibold text-ink-secondary italic">5 online (sample)</span>
            <AvatarGroup members={TEAM_AVATARS} max={4} size="md" />
          </div>
        </div>
      </div>
    </section>
  );
}
