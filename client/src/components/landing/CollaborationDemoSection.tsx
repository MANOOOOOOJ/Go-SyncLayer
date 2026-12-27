import { motion } from 'framer-motion';
import { MousePointer2, Pencil, Square, StickyNote, Type } from 'lucide-react';
import { useState } from 'react';
import { cn } from '../../utils/cn';
import { Avatar, Badge, Card, SectionHeading } from '../ui';

type PreviewTabId = 'design-lab' | 'brainstorm' | 'flowchart';

interface PreviewTab {
  id: PreviewTabId;
  label: string;
  title: string;
}

const TABS: readonly PreviewTab[] = [
  { id: 'design-lab', label: 'Design Lab', title: 'Homepage Wireframe Sprint' },
  { id: 'brainstorm', label: 'Brainstorm', title: 'Q1 Feature Ideas' },
  { id: 'flowchart', label: 'Flowchart', title: 'Sync Architecture Flow' },
];

const PREVIEW_USERS = [
  { id: 'u1', name: 'Aarav', tone: 'sky' as const, status: 'Viewing' },
  { id: 'u2', name: 'Diya', tone: 'pink' as const, status: 'Editing' },
  { id: 'u3', name: 'Rohan', tone: 'lavender' as const, status: 'Editing' },
];

function CursorTag({
  name,
  color,
  animateX,
  animateY,
  duration,
}: {
  name: string;
  color: string;
  animateX: number[];
  animateY: number[];
  duration: number;
}) {
  return (
    <motion.div
      aria-hidden="true"
      className="pointer-events-none absolute top-1/2 left-1/2 hidden items-center gap-1 sm:flex"
      animate={{ x: animateX, y: animateY }}
      transition={{ duration, repeat: Infinity, ease: 'easeInOut' }}
    >
      <MousePointer2
        className="h-4 w-4 -rotate-12 drop-shadow-sm"
        style={{ color, fill: color }}
      />
      <span
        className="rounded-full px-2 py-0.5 text-[10px] font-bold text-white shadow-sm"
        style={{ backgroundColor: color }}
      >
        {name}
      </span>
    </motion.div>
  );
}

export function CollaborationDemoSection() {
  const [activeTab, setActiveTab] = useState<PreviewTabId>('design-lab');
  const current = TABS.find((t) => t.id === activeTab) ?? TABS[0]!;

  return (
    <section
      id="preview"
      className="mx-auto max-w-6xl scroll-mt-20 px-4 py-14 sm:px-6 sm:py-20 lg:px-8"
    >
      <SectionHeading
        eyebrow="Interactive UI Preview"
        eyebrowTone="pink"
        title="Built for effortless visual collaboration"
        subtitle="Switch boards below to preview the SyncLayer canvas aesthetic. Genuine multi-browser Socket.IO collaboration activates in Phase 7."
      />

      <Card radius="3xl" className="mt-10 overflow-hidden p-3 sm:p-4">
        {/* Mock canvas top toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border-subtle bg-canvas/85 px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Workspace preview tabs">
            {TABS.map((tab) => {
              const selected = tab.id === activeTab;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setActiveTab(tab.id)}
                  className={cn(
                    'rounded-full px-3.5 py-1.5 text-xs font-semibold transition-all',
                    selected
                      ? 'bg-surface text-ink-primary shadow-pill ring-1 ring-border-lavender'
                      : 'text-ink-secondary hover:bg-nav-active/70 hover:text-ink-primary',
                  )}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2.5">
            <Badge tone="mint" withDot className="hidden sm:inline-flex">
              UI Preview Only
            </Badge>
            <div className="flex items-center -space-x-2">
              {PREVIEW_USERS.map((user) => (
                <Avatar key={user.id} name={user.name} tone={user.tone} size="sm" />
              ))}
            </div>
          </div>
        </div>

        {/* Dot-grid board stage */}
        <div className="bg-dot-grid relative mt-3 h-[320px] overflow-hidden rounded-2xl border border-border-subtle bg-[#fcfbfe] sm:h-[360px]">
          {/* Left floating mini-tool rail */}
          <div
            aria-hidden="true"
            className="absolute top-1/2 left-3.5 z-10 hidden -translate-y-1/2 flex-col gap-2 rounded-2xl border border-border-subtle bg-surface/95 p-2 shadow-card sm:flex"
          >
            {[MousePointer2, Pencil, Square, StickyNote, Type].map((Icon, idx) => (
              <span
                key={idx}
                className={cn(
                  'inline-flex h-8 w-8 items-center justify-center rounded-xl',
                  idx === 1 ? 'bg-nav-active text-accent-violet' : 'text-ink-muted',
                )}
              >
                <Icon className="h-4 w-4" strokeWidth={1.9} />
              </span>
            ))}
          </div>

          {/* Board label pill */}
          <div className="absolute top-3.5 left-4 z-10 rounded-full border border-border-subtle bg-surface/90 px-3 py-1 text-xs font-semibold text-ink-primary shadow-pill sm:left-16">
            {current.title}
          </div>

          {/* Dynamic preview content */}
          {activeTab === 'design-lab' && (
            <div className="absolute inset-0 flex items-center justify-center px-6 sm:pl-16">
              <div className="grid w-full max-w-2xl grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="rounded-2xl border border-[#fbcfe8] bg-[#fdf2f8] p-4 shadow-pill sm:-rotate-2">
                  <p className="text-[11px] font-bold text-[#be185d] uppercase">Sticky note</p>
                  <p className="mt-1.5 text-sm font-medium text-ink-primary">
                    Soft pastel hero with glass whiteboard card
                  </p>
                </div>
                <div className="rounded-2xl border border-[#ddd6fe] bg-[#f5f3ff] p-4 shadow-pill">
                  <p className="text-[11px] font-bold text-[#6d28d9] uppercase">Component</p>
                  <div className="mt-2.5 space-y-2">
                    <div className="h-2.5 w-3/4 rounded-full bg-[#c4b5fd]" />
                    <div className="h-2 w-full rounded-full bg-[#e9d5ff]" />
                    <div className="mt-3 h-6 w-24 rounded-full bg-ink-primary" />
                  </div>
                </div>
                <div className="rounded-2xl border border-[#bfdbfe] bg-[#eff6ff] p-4 shadow-pill sm:rotate-2">
                  <p className="text-[11px] font-bold text-[#1d4ed8] uppercase">Checklist</p>
                  <p className="mt-1.5 text-sm font-medium text-ink-primary">
                    Responsive mobile drawer + reduced motion
                  </p>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'brainstorm' && (
            <div className="absolute inset-0 flex items-center justify-center px-6 sm:pl-16">
              <div className="grid w-full max-w-xl grid-cols-2 gap-4">
                <div className="rounded-2xl border border-[#fbcfe8] bg-[#fce7f3] p-4 shadow-pill -rotate-2">
                  <p className="text-sm font-semibold text-ink-primary">Template gallery filters</p>
                </div>
                <div className="rounded-2xl border border-[#fef08a] bg-[#fef9c3] p-4 shadow-pill rotate-2">
                  <p className="text-sm font-semibold text-ink-primary">Keyboard shortcuts (⌘K)</p>
                </div>
                <div className="rounded-2xl border border-[#bbf7d0] bg-[#dcfce7] p-4 shadow-pill rotate-1">
                  <p className="text-sm font-semibold text-ink-primary">Export board as PNG/SVG</p>
                </div>
                <div className="rounded-2xl border border-[#ddd6fe] bg-[#ede9fe] p-4 shadow-pill -rotate-1">
                  <p className="text-sm font-semibold text-ink-primary">Live invite link expiry</p>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'flowchart' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 sm:flex-row sm:gap-5 sm:pl-16">
              <div className="rounded-2xl border border-[#bfdbfe] bg-surface px-5 py-3 text-center shadow-card">
                <p className="text-xs font-bold text-[#1d4ed8]">Client Canvas</p>
                <p className="text-[11px] text-ink-muted">Konva + React 19</p>
              </div>
              <span className="h-6 w-0.5 bg-accent-lavender/70 sm:h-0.5 sm:w-10" aria-hidden="true" />
              <div className="rounded-2xl border border-[#ddd6fe] bg-card-tint px-5 py-3 text-center shadow-card">
                <p className="text-xs font-bold text-accent-violet">Socket.IO Gateway</p>
                <p className="text-[11px] text-ink-muted">Zod + RBAC Rooms</p>
              </div>
              <span className="h-6 w-0.5 bg-accent-lavender/70 sm:h-0.5 sm:w-10" aria-hidden="true" />
              <div className="rounded-2xl border border-[#bbf7d0] bg-[#ecfdf5] px-5 py-3 text-center shadow-card">
                <p className="text-xs font-bold text-[#047857]">PostgreSQL</p>
                <p className="text-[11px] text-ink-muted">Batched Prisma Flush</p>
              </div>
            </div>
          )}

          {/* Subtle illustrative preview cursors */}
          <CursorTag
            name="Diya"
            color="#F472B6"
            animateX={[-120, -60, -95, -120]}
            animateY={[-55, -20, 15, -55]}
            duration={7.2}
          />
          <CursorTag
            name="Aarav"
            color="#60A5FA"
            animateX={[70, 115, 55, 70]}
            animateY={[35, -10, 48, 35]}
            duration={8.4}
          />
        </div>
      </Card>
    </section>
  );
}
