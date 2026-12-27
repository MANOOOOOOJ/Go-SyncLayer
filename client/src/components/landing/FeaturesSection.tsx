import {
  Database,
  Layers,
  LayoutTemplate,
  MousePointer2,
  PenTool,
  ShieldCheck,
} from 'lucide-react';
import { Card, SectionHeading } from '../ui';

const FEATURES = [
  {
    title: 'Fluid Collaborative Canvas',
    description:
      'Sketch with pencil, shapes, lines, arrows, text, and sticky notes using a responsive mouse- and touch-friendly Konva stage.',
    icon: PenTool,
    tileClass: 'bg-[#fdf2f8] text-[#db2777] border-[#fbcfe8]',
  },
  {
    title: 'Live Cursors & Presence',
    description:
      'See who is inside your workspace, whether they are editing or viewing, and follow collaborator cursors in real time.',
    icon: MousePointer2,
    tileClass: 'bg-[#eff6ff] text-[#2563eb] border-[#bfdbfe]',
  },
  {
    title: 'Organized Shared Workspaces',
    description:
      'Group ideas into dedicated boards with custom pastel covers, descriptions, privacy modes, and instant search.',
    icon: Layers,
    tileClass: 'bg-[#f5f3ff] text-[#7c3aed] border-[#ddd6fe]',
  },
  {
    title: 'Fine-Grained Permissions',
    description:
      'Invite collaborators via secure links and assign Owner, Editor, or Viewer roles enforced server-side on every request.',
    icon: ShieldCheck,
    tileClass: 'bg-[#ecfdf5] text-[#059669] border-[#a7f3d0]',
  },
  {
    title: 'Starter Templates',
    description:
      'Launch fast with ready-made boards for Brainstorming, Project Planning, Mind Maps, Study Planners, Meetings, and Flowcharts.',
    icon: LayoutTemplate,
    tileClass: 'bg-[#fff7ed] text-[#ea580c] border-[#fed7aa]',
  },
  {
    title: 'Persistent Auto-Save',
    description:
      'Batched canvas operations persist to PostgreSQL through Prisma so your team never loses work across reloads or reconnects.',
    icon: Database,
    tileClass: 'bg-[#f0f9ff] text-[#0284c7] border-[#bae6fd]',
  },
] as const;

export function FeaturesSection() {
  return (
    <section
      id="features"
      className="mx-auto max-w-6xl scroll-mt-20 px-4 py-14 sm:px-6 sm:py-20 lg:px-8"
    >
      <SectionHeading
        eyebrow="Features"
        eyebrowTone="lavender"
        title="Everything your team needs to think together"
        subtitle="Built around speed, clarity, and minimalist design—without the clutter of oversized enterprise suites."
      />

      <div className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {FEATURES.map((feature) => {
          const Icon = feature.icon;
          return (
            <Card key={feature.title} interactive className="p-6">
              <div
                className={`inline-flex h-11 w-11 items-center justify-center rounded-2xl border ${feature.tileClass}`}
              >
                <Icon className="h-5 w-5" strokeWidth={1.9} />
              </div>
              <h3 className="mt-4 text-[17px] font-bold tracking-[-0.015em] text-ink-primary">
                {feature.title}
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-ink-secondary">
                {feature.description}
              </p>
            </Card>
          );
        })}
      </div>
    </section>
  );
}
