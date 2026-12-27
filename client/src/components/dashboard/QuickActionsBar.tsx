import { Bell, Compass, LayoutTemplate, Plus } from 'lucide-react';
import { Link } from 'react-router-dom';

interface QuickActionsBarProps {
  onCreateWorkspace: () => void;
}

export function QuickActionsBar({ onCreateWorkspace }: QuickActionsBarProps) {
  return (
    <div className="flex flex-wrap items-center gap-2.5" aria-label="Quick actions">
      <button
        type="button"
        onClick={onCreateWorkspace}
        className="inline-flex items-center gap-2 rounded-full border border-border-lavender bg-card-tint/85 px-3.5 py-2 text-xs font-semibold text-ink-primary transition-colors hover:bg-nav-active"
      >
        <Plus className="h-3.5 w-3.5 text-accent-violet" />
        <span>New workspace</span>
      </button>
      <Link
        to="/templates"
        className="inline-flex items-center gap-2 rounded-full border border-border-subtle bg-surface px-3.5 py-2 text-xs font-semibold text-ink-secondary shadow-pill transition-colors hover:border-border-lavender hover:text-ink-primary"
      >
        <LayoutTemplate className="h-3.5 w-3.5 text-accent-pink" />
        <span>Browse templates</span>
      </Link>
      <Link
        to="/explore"
        className="inline-flex items-center gap-2 rounded-full border border-border-subtle bg-surface px-3.5 py-2 text-xs font-semibold text-ink-secondary shadow-pill transition-colors hover:border-border-lavender hover:text-ink-primary"
      >
        <Compass className="h-3.5 w-3.5 text-accent-sky" />
        <span>Explore boards</span>
      </Link>
      <Link
        to="/notifications"
        className="inline-flex items-center gap-2 rounded-full border border-border-subtle bg-surface px-3.5 py-2 text-xs font-semibold text-ink-secondary shadow-pill transition-colors hover:border-border-lavender hover:text-ink-primary"
      >
        <Bell className="h-3.5 w-3.5 text-accent-lavender" />
        <span>Activity &amp; alerts</span>
      </Link>
    </div>
  );
}
