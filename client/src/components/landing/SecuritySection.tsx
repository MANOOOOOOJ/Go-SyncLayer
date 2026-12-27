import { KeyRound, Lock, Shield, UserCheck } from 'lucide-react';
import { Card, SectionHeading } from '../ui';

const PILLARS = [
  {
    title: 'Hashed Passwords & Sessions',
    description:
      'Credentials use bcryptjs hashing (cost 12); rotating refresh tokens are SHA-256 hashed in PostgreSQL—never plaintext.',
    icon: Lock,
    status: 'Phase 4 activation',
  },
  {
    title: 'Server-Side RBAC',
    description:
      'A shared permission matrix governs OWNER, EDITOR, and VIEWER actions identically across REST routes and Socket.IO rooms.',
    icon: UserCheck,
    status: 'Matrix ready in @synclayer/shared',
  },
  {
    title: 'Safe Invite Tokens',
    description:
      'Workspace invitations use high-entropy random tokens stored hashed with configurable expiry and max-use limits.',
    icon: KeyRound,
    status: 'Schema ready (Phase 5)',
  },
  {
    title: 'Validated Inputs & CORS',
    description:
      'Zod v4 schemas validate HTTP and socket payloads; Helmet, rate limiting, and origin allowlists are wired in the Express shell.',
    icon: Shield,
    status: 'Active in Phase 1 shell',
  },
] as const;

export function SecuritySection() {
  return (
    <section
      id="security"
      className="mx-auto max-w-6xl scroll-mt-20 px-4 py-14 sm:px-6 sm:py-20 lg:px-8"
    >
      <div className="rounded-[30px] border border-border-subtle bg-surface/85 p-6 shadow-soft sm:p-10">
        <SectionHeading
          eyebrow="Security & Privacy"
          eyebrowTone="mint"
          title="Engineered with zero shortcuts"
          subtitle="Clear separation between what is already wired today and what activates when PostgreSQL joins in Phase 4."
        />

        <div className="mt-10 grid gap-5 sm:grid-cols-2">
          {PILLARS.map((pillar) => {
            const Icon = pillar.icon;
            return (
              <Card key={pillar.title} variant="tinted" className="p-5 sm:p-6">
                <div className="flex items-start gap-4">
                  <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/80 bg-surface text-accent-violet shadow-pill">
                    <Icon className="h-5 w-5" strokeWidth={1.9} />
                  </span>
                  <div>
                    <h3 className="text-[15px] font-bold text-ink-primary">{pillar.title}</h3>
                    <p className="mt-1.5 text-sm leading-relaxed text-ink-secondary">
                      {pillar.description}
                    </p>
                    <p className="mt-2.5 text-[11px] font-semibold tracking-wide text-accent-violet uppercase">
                      {pillar.status}
                    </p>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      </div>
    </section>
  );
}
