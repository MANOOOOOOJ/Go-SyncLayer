import { Badge, Card } from '../components/ui';
import { AppShellLayout } from '../layouts/AppShellLayout';

const SETTINGS_GROUPS = [
  {
    title: 'Account & Security',
    detail: 'Password updates, active sessions, and token revocation (activates in Phase 4).',
  },
  {
    title: 'Workspace Preferences',
    detail: 'Default visibility, canvas grid preference, and reduced-motion override (Phase 5–6).',
  },
  {
    title: 'Notifications',
    detail: 'Invitation alerts and live collaboration digest controls (activates in Phase 9).',
  },
] as const;

export function SettingsPage() {
  return (
    <AppShellLayout>
      <div className="max-w-3xl space-y-6">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-2xl font-extrabold tracking-[-0.025em] text-ink-primary">Settings</h1>
          <Badge tone="lavender">Scheduled · Phase 4</Badge>
        </div>

        <div className="space-y-4">
          {SETTINGS_GROUPS.map((group) => (
            <Card key={group.title} className="p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-[15px] font-bold text-ink-primary">{group.title}</h2>
                <Badge tone="neutral">Read-only preview</Badge>
              </div>
              <p className="mt-2 text-sm leading-relaxed text-ink-secondary">{group.detail}</p>
            </Card>
          ))}
        </div>
      </div>
    </AppShellLayout>
  );
}
