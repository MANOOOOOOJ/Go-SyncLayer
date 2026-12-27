import { Bell } from 'lucide-react';
import { Badge, Card, EmptyState } from '../components/ui';
import { SAMPLE_ACTIVITIES, SAMPLE_NOTIFICATIONS } from '../data/sampleDashboardData';
import { AppShellLayout } from '../layouts/AppShellLayout';
import { RecentActivityPanel } from '../components/dashboard/RecentActivityPanel';

export function NotificationsPage() {
  return (
    <AppShellLayout>
      <div className="space-y-6">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-2xl font-extrabold tracking-[-0.025em] text-ink-primary">
            Notifications &amp; Activity
          </h1>
          <Badge tone="pink">Sample Data · Phase 9 Live Feed</Badge>
        </div>

        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_320px]">
          <Card radius="3xl" className="p-5 sm:p-6">
            <h2 className="text-base font-bold text-ink-primary">Inbox (sample)</h2>
            <ul className="mt-4 space-y-3">
              {SAMPLE_NOTIFICATIONS.map((note) => (
                <li
                  key={note.id}
                  className="rounded-2xl border border-border-subtle bg-canvas/55 p-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-semibold text-ink-primary">{note.title}</p>
                    {note.unread && <Badge tone="pink">Unread</Badge>}
                  </div>
                  <p className="mt-1.5 text-sm text-ink-secondary">{note.body}</p>
                  <p className="mt-2 text-xs text-ink-muted">{note.timeAgo}</p>
                </li>
              ))}
            </ul>
            <EmptyState
              className="mt-5"
              icon={<Bell className="h-5 w-5" />}
              title="Real-time notifications connect in Phase 9"
              description="Invitation alerts, membership changes, and unread badges will persist to PostgreSQL and push over Socket.IO."
            />
          </Card>

          <RecentActivityPanel activities={SAMPLE_ACTIVITIES} />
        </div>
      </div>
    </AppShellLayout>
  );
}
