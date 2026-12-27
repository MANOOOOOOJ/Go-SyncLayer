import { Avatar, Badge, Card } from '../components/ui';
import { SAMPLE_CURRENT_USER } from '../data/sampleDashboardData';
import { AppShellLayout } from '../layouts/AppShellLayout';

export function ProfilePage() {
  return (
    <AppShellLayout>
      <div className="max-w-2xl space-y-6">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-2xl font-extrabold tracking-[-0.025em] text-ink-primary">
            User Profile
          </h1>
          <Badge tone="lavender">Scheduled · Phase 4</Badge>
        </div>

        <Card radius="3xl" className="p-6 sm:p-8">
          <div className="flex flex-col items-start gap-5 sm:flex-row sm:items-center">
            <Avatar
              name={SAMPLE_CURRENT_USER.shortName}
              tone={SAMPLE_CURRENT_USER.tone}
              size="lg"
              online
            />
            <div>
              <h2 className="text-lg font-bold text-ink-primary">{SAMPLE_CURRENT_USER.name}</h2>
              <p className="text-sm text-ink-secondary">{SAMPLE_CURRENT_USER.roleTitle}</p>
              <p className="mt-1 text-xs text-ink-muted">
                No authenticated session exists yet — real profiles load from PostgreSQL starting in
                Phase 4.
              </p>
            </div>
          </div>
        </Card>
      </div>
    </AppShellLayout>
  );
}
