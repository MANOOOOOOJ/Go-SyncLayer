import {
  VERSION_LIMITS,
  type BoardVersionReason,
  type BoardVersionSummaryDTO,
} from '@synclayer/shared';
import { Eye, History, Loader2, Save, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { cn } from '../../utils/cn';
import { Avatar, Badge, Button, Skeleton } from '../ui';

interface VersionHistoryDrawerProps {
  open: boolean;
  versions: readonly BoardVersionSummaryDTO[];
  currentRevision: number;
  maxPerDocument: number;
  autoIntervalRevisions: number;
  loading: boolean;
  error: string | null;
  canWrite: boolean;
  isArchived: boolean;
  activePreviewId: string | null;
  onClose: () => void;
  onCreateVersion: (label: string) => Promise<void>;
  onPreviewVersion: (versionId: string) => void;
}

const REASON_META: Record<
  BoardVersionReason,
  { label: string; tone: 'lavender' | 'neutral' | 'pink' | 'sky' }
> = {
  MANUAL: { label: 'Manual', tone: 'lavender' },
  AUTO: { label: 'Auto', tone: 'neutral' },
  PRE_RESTORE: { label: 'Pre-restore', tone: 'pink' },
  RESTORE: { label: 'Restore', tone: 'sky' },
};

function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
}

export function VersionHistoryDrawer({
  open,
  versions,
  currentRevision,
  maxPerDocument,
  autoIntervalRevisions,
  loading,
  error,
  canWrite,
  isArchived,
  activePreviewId,
  onClose,
  onCreateVersion,
  onPreviewVersion,
}: VersionHistoryDrawerProps) {
  const [label, setLabel] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = label.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      await onCreateVersion(trimmed);
      setLabel('');
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to save version.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <aside
      aria-label="Version history"
      className="fixed top-14 right-0 bottom-0 z-30 flex w-full flex-col border-l border-border-subtle bg-surface/96 shadow-elevated backdrop-blur-md sm:w-[360px]"
    >
      {/* Header */}
      <div className="flex shrink-0 items-start justify-between gap-2 border-b border-border-subtle px-4 py-3.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-accent-violet" aria-hidden="true" />
            <h2 className="text-sm font-extrabold text-ink-primary">Version history</h2>
          </div>
          <p className="mt-0.5 text-[11px] text-ink-muted">
            Current rev {currentRevision} · Keeps up to {maxPerDocument} versions (oldest auto
            checkpoints every {autoIntervalRevisions} rev prune first).
          </p>
        </div>
        <button
          type="button"
          aria-label="Close version history"
          onClick={onClose}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-ink-secondary transition-colors hover:bg-nav-active/70 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Save manual version form */}
      {canWrite && !isArchived ? (
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="shrink-0 space-y-2 border-b border-border-subtle bg-canvas/55 px-4 py-3"
        >
          <label
            htmlFor="version-label-input"
            className="block text-[11px] font-bold text-ink-secondary"
          >
            Save manual checkpoint
          </label>
          <div className="flex items-center gap-2">
            <input
              id="version-label-input"
              type="text"
              aria-label="Version label"
              placeholder="e.g. Before sprint review"
              maxLength={VERSION_LIMITS.MAX_LABEL_LENGTH}
              value={label}
              onChange={(e) => {
                setLabel(e.target.value);
                if (saveError) setSaveError(null);
              }}
              className="h-9 min-w-0 flex-1 rounded-xl border border-border-subtle bg-surface px-3 text-xs text-ink-primary placeholder:text-ink-muted focus:border-border-lavender focus:outline-none focus:ring-2 focus:ring-accent-lavender/60"
            />
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={!label.trim() || saving}
              leftIcon={
                saving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )
              }
            >
              Save
            </Button>
          </div>
          {saveError && (
            <p role="alert" className="text-[11px] font-medium text-[#be123c]">
              {saveError}
            </p>
          )}
        </form>
      ) : (
        <div className="shrink-0 border-b border-border-subtle bg-canvas/55 px-4 py-2.5 text-[11px] text-ink-secondary">
          {isArchived
            ? 'Archived workspace — version history is read-only.'
            : 'View-only access — you can browse and preview saved versions.'}
        </div>
      )}

      {/* List */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {error && (
          <div
            role="alert"
            className="mb-3 rounded-2xl border border-[#fecdd3] bg-[#fff1f2] px-3 py-2 text-xs text-[#be123c]"
          >
            {error}
          </div>
        )}

        {loading ? (
          <div className="space-y-2.5">
            <Skeleton className="h-20 w-full rounded-2xl" />
            <Skeleton className="h-20 w-full rounded-2xl" />
            <Skeleton className="h-20 w-full rounded-2xl" />
          </div>
        ) : versions.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border-lavender bg-canvas/60 px-4 py-8 text-center">
            <History className="mx-auto h-6 w-6 text-accent-violet/70" aria-hidden="true" />
            <p className="mt-2 text-xs font-bold text-ink-primary">No saved versions yet</p>
            <p className="mt-1 text-[11px] text-ink-secondary">
              Save a named checkpoint above, or edit the board — auto checkpoints are captured
              every {autoIntervalRevisions} accepted revisions.
            </p>
          </div>
        ) : (
          <ul className="space-y-2.5" aria-label="Saved board versions">
            {versions.map((v) => {
              const meta = REASON_META[v.reason];
              const isPreviewing = activePreviewId === v.id;
              return (
                <li
                  key={v.id}
                  className={cn(
                    'rounded-2xl border bg-surface p-3 shadow-pill transition-colors',
                    isPreviewing
                      ? 'border-accent-violet ring-2 ring-accent-lavender/50'
                      : 'border-border-subtle hover:border-border-lavender',
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={meta.tone}>{meta.label}</Badge>
                        <span className="text-[11px] font-semibold text-ink-muted tabular-nums">
                          rev {v.revision}
                        </span>
                      </div>
                      <p className="mt-1.5 break-words text-xs font-bold text-ink-primary">
                        {v.label}
                      </p>
                    </div>
                  </div>

                  <div className="mt-2.5 flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <Avatar
                        name={v.createdBy?.name ?? 'Deleted user'}
                        src={v.createdBy?.avatarUrl ?? undefined}
                        size="sm"
                      />
                      <span className="truncate text-[11px] text-ink-secondary">
                        {v.objectCount} object{v.objectCount === 1 ? '' : 's'} ·{' '}
                        {formatRelativeTime(v.createdAt)}
                      </span>
                    </div>

                    <button
                      type="button"
                      aria-label={`Preview ${v.label}`}
                      onClick={() => onPreviewVersion(v.id)}
                      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-border-subtle bg-canvas/70 px-2.5 text-[11px] font-semibold text-ink-primary transition-colors hover:border-accent-lavender hover:bg-nav-active hover:text-accent-violet focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender"
                    >
                      <Eye className="h-3 w-3" aria-hidden="true" />
                      <span>Preview</span>
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
