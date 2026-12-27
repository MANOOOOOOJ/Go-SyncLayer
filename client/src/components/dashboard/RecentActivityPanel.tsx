import { ArrowRight, FileText, MoveUpRight, StickyNote, Type, Users } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { SampleActivity, SampleActivityKind } from '../../data/sampleDashboardData';
import { Card } from '../ui';

const ACTIVITY_ICON_STYLE: Record<
  SampleActivityKind,
  { Icon: typeof StickyNote; className: string }
> = {
  sticky: {
    Icon: StickyNote,
    className: 'bg-[#fce7f3] text-[#db2777] border-[#fbcfe8]',
  },
  shape: {
    Icon: MoveUpRight,
    className: 'bg-[#dbeafe] text-[#2563eb] border-[#bfdbfe]',
  },
  text: {
    Icon: Type,
    className: 'bg-[#ede9fe] text-[#7c3aed] border-[#ddd6fe]',
  },
  member: {
    Icon: Users,
    className: 'bg-[#dcfce7] text-[#059669] border-[#bbf7d0]',
  },
  board: {
    Icon: FileText,
    className: 'bg-[#fef3c7] text-[#d97706] border-[#fde68a]',
  },
};

interface RecentActivityPanelProps {
  activities: readonly SampleActivity[];
}

export function RecentActivityPanel({ activities }: RecentActivityPanelProps) {
  return (
    <Card radius="3xl" className="p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[15px] font-bold text-ink-primary">Recent Activity</h2>
        <Link
          to="/notifications"
          className="inline-flex items-center gap-1 text-xs font-semibold text-ink-secondary transition-colors hover:text-accent-violet"
        >
          <span>View all</span>
          <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      </div>

      <ul className="mt-4 space-y-3">
        {activities.map((item) => {
          const { Icon, className } = ACTIVITY_ICON_STYLE[item.kind];
          return (
            <li key={item.id} className="flex items-start gap-3">
              <span
                className={`mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${className}`}
              >
                <Icon className="h-4 w-4" strokeWidth={1.9} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[13px] leading-snug font-medium text-ink-primary">
                  {item.summary}
                </p>
                <p className="mt-0.5 text-[11px] text-ink-muted">{item.timeAgo}</p>
              </div>
            </li>
          );
        })}
      </ul>

      <p className="mt-4 border-t border-border-subtle/75 pt-3 text-[11px] text-ink-muted">
        Sample data only · Persisted activity activates in Phase 9.
      </p>
    </Card>
  );
}
