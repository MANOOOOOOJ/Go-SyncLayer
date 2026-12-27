import { FolderPlus, Radio, UserPlus } from 'lucide-react';
import { Card, SectionHeading } from '../ui';

const STEPS = [
  {
    step: '01',
    title: 'Create a workspace',
    description:
      'Start from a blank canvas or one of seven starter templates, pick a pastel cover, and choose private, team, or public visibility.',
    icon: FolderPlus,
    accent: 'from-[#fce7f3] to-[#f5f3ff] text-[#be185d]',
  },
  {
    step: '02',
    title: 'Invite your team',
    description:
      'Share a time-limited invite link or email invitation with Editor or Viewer permissions validated by the server.',
    icon: UserPlus,
    accent: 'from-[#eff6ff] to-[#ede9fe] text-[#1d4ed8]',
  },
  {
    step: '03',
    title: 'Build in real time',
    description:
      'Sketch, map flows, drop sticky notes, and review activity logs together with automatic reconnection and persistence.',
    icon: Radio,
    accent: 'from-[#ecfdf5] to-[#eff6ff] text-[#047857]',
  },
] as const;

export function HowItWorksSection() {
  return (
    <section
      id="how-it-works"
      className="mx-auto max-w-6xl scroll-mt-20 px-4 py-14 sm:px-6 sm:py-20 lg:px-8"
    >
      <SectionHeading
        eyebrow="How it works"
        eyebrowTone="sky"
        title="From blank idea to shared plan in minutes"
        subtitle="Three simple steps connect your team in one calm, synchronized workspace."
      />

      <div className="relative mt-12 grid gap-5 md:grid-cols-3">
        {/* Subtle desktop connector line */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-14 right-20 left-20 hidden border-t border-dashed border-border-lavender md:block"
        />

        {STEPS.map((item) => {
          const Icon = item.icon;
          return (
            <Card key={item.step} className="relative p-6 sm:p-7">
              <div className="flex items-center justify-between">
                <span
                  className={`inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br ${item.accent} shadow-pill`}
                >
                  <Icon className="h-5 w-5" strokeWidth={1.9} />
                </span>
                <span className="text-xs font-bold tracking-widest text-ink-muted tabular-nums">
                  {item.step}
                </span>
              </div>
              <h3 className="mt-5 text-lg font-bold tracking-[-0.015em] text-ink-primary">
                {item.title}
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-ink-secondary">{item.description}</p>
            </Card>
          );
        })}
      </div>
    </section>
  );
}
