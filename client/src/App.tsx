import { CheckCircle2, Circle, Database, Radio, Server } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { HealthStatusDTO } from '@synclayer/shared';
import { SyncLayerLogo } from './components/brand/SyncLayerLogo';
import { fetchHealthStatus } from './services/api';

type ProbeState =
  | { status: 'loading' }
  | { status: 'connected'; data: HealthStatusDTO }
  | { status: 'error'; message: string };

const PHASE_1_CHECKLIST = [
  'Monorepo workspaces (shared, server, client)',
  'Design system tokens mapped from reference',
  'Prisma 7 PostgreSQL schema (9 normalized models)',
  'Shared Zod v4 validation & Socket.IO event contracts',
  'Express 5 API + Socket.IO server shell',
];

export function App() {
  const [probe, setProbe] = useState<ProbeState>({ status: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    fetchHealthStatus(controller.signal)
      .then((data) => setProbe({ status: 'connected', data }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setProbe({
          status: 'error',
          message: error instanceof Error ? error.message : 'Unable to reach API',
        });
      });

    return () => controller.abort();
  }, []);

  return (
    <main className="min-h-screen bg-canvas px-6 py-12 text-ink-primary">
      <div className="mx-auto max-w-3xl space-y-6">
        <header className="flex items-center justify-between">
          <SyncLayerLogo size={34} />
          <span className="rounded-full border border-border-lavender bg-card-tint px-3.5 py-1 text-xs font-semibold text-accent-violet">
            Phase 1 · Architecture Shell
          </span>
        </header>

        <section
          className="rounded-3xl border border-white/80 p-8 shadow-soft"
          style={{ background: 'var(--gradient-hero)' }}
        >
          <h1 className="text-3xl font-extrabold tracking-[-0.03em] text-ink-primary sm:text-4xl">
            Work together. Stay in sync.
          </h1>
          <p className="mt-2.5 max-w-xl text-sm leading-relaxed text-ink-secondary sm:text-base">
            Go-SyncLayer Phase 1 scaffolding is initialized. Feature pages, dashboard UI,
            authentication, workspace management, and the Konva real-time whiteboard follow in
            Phases 2–10 after this foundation is approved.
          </p>
        </section>

        <section className="grid gap-4 sm:grid-cols-3">
          <div className="rounded-2xl border border-border-subtle bg-surface p-4 shadow-card">
            <div className="flex items-center gap-2 text-xs font-semibold text-ink-muted">
              <Server className="h-4 w-4 text-accent-lavender" />
              API Server
            </div>
            <p className="mt-2 text-sm font-bold text-ink-primary">
              {probe.status === 'loading' && 'Checking...'}
              {probe.status === 'connected' && `Online (v${probe.data.phase}.0 shell)`}
              {probe.status === 'error' && 'Unreachable'}
            </p>
            <p className="mt-1 text-xs text-ink-muted">
              {probe.status === 'error'
                ? probe.message
                : 'GET /api/health via Vite proxy'}
            </p>
          </div>

          <div className="rounded-2xl border border-border-subtle bg-surface p-4 shadow-card">
            <div className="flex items-center gap-2 text-xs font-semibold text-ink-muted">
              <Database className="h-4 w-4 text-accent-sky" />
              PostgreSQL
            </div>
            <p className="mt-2 text-sm font-bold text-ink-primary">
              {probe.status === 'connected' ? probe.data.database : 'Pending API'}
            </p>
            <p className="mt-1 text-xs text-ink-muted">
              {probe.status === 'connected' && probe.data.databaseNote
                ? 'Configured in Phase 4'
                : 'Prisma 7 + @prisma/adapter-pg'}
            </p>
          </div>

          <div className="rounded-2xl border border-border-subtle bg-surface p-4 shadow-card">
            <div className="flex items-center gap-2 text-xs font-semibold text-ink-muted">
              <Radio className="h-4 w-4 text-accent-pink" />
              Socket.IO
            </div>
            <p className="mt-2 text-sm font-bold text-ink-primary">
              {probe.status === 'connected'
                ? `${probe.data.realtime.connectedClients} connected`
                : 'Standby'}
            </p>
            <p className="mt-1 text-xs text-ink-muted">Rooms activate in Phase 7</p>
          </div>
        </section>

        <section className="rounded-3xl border border-border-subtle bg-surface p-6 shadow-card">
          <h2 className="text-sm font-bold text-ink-primary">Phase 1 Foundation Checklist</h2>
          <ul className="mt-4 space-y-2.5">
            {PHASE_1_CHECKLIST.map((item) => (
              <li key={item} className="flex items-center gap-2.5 text-sm text-ink-secondary">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-status-online" />
                {item}
              </li>
            ))}
            <li className="flex items-center gap-2.5 text-sm text-ink-muted">
              <Circle className="h-4 w-4 shrink-0 text-border-lavender" />
              Next: Phase 2 — Design system &amp; marketing landing page
            </li>
          </ul>
        </section>
      </div>
    </main>
  );
}
