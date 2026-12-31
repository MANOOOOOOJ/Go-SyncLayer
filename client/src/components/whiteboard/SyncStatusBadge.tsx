import { AlertTriangle, Check, CloudOff, Eye, Loader2, Lock, RefreshCw } from 'lucide-react';
import { Badge } from '../ui';
import type { SaveStatus } from './engine/autosaveQueue';

interface SyncStatusBadgeProps {
  canWrite: boolean;
  isArchived: boolean;
  status: SaveStatus;
  unsavedCount: number;
  conflictCount: number;
  onRetry: () => void;
}

export function SyncStatusBadge({
  canWrite,
  isArchived,
  status,
  unsavedCount,
  conflictCount,
  onRetry,
}: SyncStatusBadgeProps) {
  if (isArchived) {
    return (
      <Badge tone="pink" className="gap-1">
        <Lock className="h-3 w-3" />
        <span>Archived · Read-only</span>
      </Badge>
    );
  }

  if (!canWrite) {
    return (
      <Badge tone="neutral" className="gap-1">
        <Eye className="h-3 w-3" />
        <span>Read-only</span>
      </Badge>
    );
  }

  if (status === 'auth_error') {
    return (
      <Badge tone="pink" className="gap-1.5">
        <AlertTriangle className="h-3 w-3" />
        <span>Sign in to save ({unsavedCount})</span>
      </Badge>
    );
  }

  if (status === 'read_only_error' || status === 'error') {
    return (
      <Badge tone="pink" className="gap-1.5">
        <AlertTriangle className="h-3 w-3" />
        <span>{status === 'read_only_error' ? 'Read-only lock' : 'Save error'} ({unsavedCount})</span>
      </Badge>
    );
  }

  if (status === 'offline' || status === 'retrying') {
    return (
      <button
        type="button"
        onClick={onRetry}
        aria-label="Retry saving changes"
        className="inline-flex items-center gap-1 rounded-full border border-[#fecdd3] bg-[#fff1f2] px-2 py-0.5 text-[11px] font-semibold text-[#be123c] transition-colors hover:bg-[#ffe4e6] sm:gap-1.5 sm:px-3 sm:py-1 sm:text-xs"
      >
        <CloudOff className="h-3 w-3" />
        <span className="hidden sm:inline">
          {status === 'offline' ? 'Offline' : 'Retrying…'} ({unsavedCount})
        </span>
        <span className="tabular-nums sm:hidden">{unsavedCount}</span>
        <RefreshCw className="h-3 w-3" />
      </button>
    );
  }

  if (status === 'saving') {
    return (
      <Badge tone="lavender" className="gap-1.5">
        <Loader2 className="h-3 w-3 animate-spin" />
        <span>Saving…</span>
      </Badge>
    );
  }

  if (status === 'pending') {
    return (
      <Badge tone="lavender" withDot>
        Unsaved ({unsavedCount})
      </Badge>
    );
  }

  if (conflictCount > 0) {
    return (
      <Badge tone="pink" className="gap-1">
        <AlertTriangle className="h-3 w-3" />
        <span>Synced · {conflictCount} conflict{conflictCount === 1 ? '' : 's'}</span>
      </Badge>
    );
  }

  return (
    <Badge tone="mint" className="gap-1">
      <Check className="h-3 w-3" />
      <span>Saved</span>
    </Badge>
  );
}
