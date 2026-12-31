import type { ReactNode, RefObject } from 'react';
import {
  ArrowLeft,
  Download,
  History,
  Keyboard,
  MessageSquare,
  Play,
  Redo2,
  RefreshCw,
  Undo2,
} from 'lucide-react';
import type { PresenceUserDTO } from '@synclayer/shared';
import { Link } from 'react-router-dom';
import { SyncLayerLogo } from '../brand/SyncLayerLogo';
import { LivePresenceBadge } from './LivePresenceBadge';
import { SyncStatusBadge } from './SyncStatusBadge';
import type { SaveStatus } from './engine/autosaveQueue';
import type { RealtimeConnectionState } from '../../services/socketService';

interface WhiteboardShellProps {
  workspaceId: string;
  workspaceName: string;
  boardTitle: string;
  canWrite: boolean;
  isArchived: boolean;
  objectCount: number;
  revision: number;
  saveStatus: SaveStatus;
  unsavedCount: number;
  conflictCount: number;
  canUndo: boolean;
  canRedo: boolean;
  isSyncingDelta: boolean;
  commentsOpen: boolean;
  openCommentCount: number;
  canReadVersions?: boolean;
  versionsOpen?: boolean;
  presentationMode?: boolean;
  presentButtonRef?: RefObject<HTMLButtonElement | null>;
  connectionState?: RealtimeConnectionState;
  onlineUsers?: PresenceUserDTO[];
  onToggleVersions?: () => void;
  onEnterPresentation?: () => void;
  onToggleComments: () => void;
  onOpenExport: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onSyncLatest: () => void;
  onRetrySave: () => void;
  onOpenShortcuts: () => void;
  children: ReactNode;
}

export function WhiteboardShell({
  workspaceId,
  workspaceName,
  boardTitle,
  canWrite,
  isArchived,
  objectCount,
  revision,
  saveStatus,
  unsavedCount,
  conflictCount,
  canUndo,
  canRedo,
  isSyncingDelta,
  commentsOpen,
  openCommentCount,
  canReadVersions = false,
  versionsOpen = false,
  presentationMode = false,
  presentButtonRef,
  connectionState = 'disconnected',
  onlineUsers = [],
  onToggleVersions,
  onEnterPresentation,
  onToggleComments,
  onOpenExport,
  onUndo,
  onRedo,
  onSyncLatest,
  onRetrySave,
  onOpenShortcuts,
  children,
}: WhiteboardShellProps) {
  return (
    <div className="relative flex h-[100dvh] w-full flex-col overflow-hidden bg-[#fcfbfe] text-ink-primary">
      {/* Compact floating glass top bar (hidden cleanly in Presentation Mode) */}
      {!presentationMode && (
        <header className="z-20 flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-border-subtle/80 bg-surface/92 px-2.5 py-1.5 backdrop-blur-md sm:h-14 sm:flex-nowrap sm:gap-2 sm:px-4 sm:py-0">
          <div className="flex min-w-0 flex-1 items-center gap-2 sm:flex-initial sm:gap-3">
            <Link
              to={`/workspaces/${workspaceId}`}
              aria-label={`Back to ${workspaceName}`}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-border-subtle bg-surface px-2 text-xs font-semibold text-ink-secondary shadow-pill transition-colors hover:border-border-lavender hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender sm:h-9 sm:px-3"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{workspaceName}</span>
            </Link>

            <div className="hidden md:block">
              <SyncLayerLogo size={22} showWordmark={false} />
            </div>

            <div className="min-w-0 flex-1 sm:flex-initial">
              <h1 className="truncate text-[13px] font-bold text-ink-primary sm:text-[15px]">
                {boardTitle}
              </h1>
              <p className="hidden text-[11px] text-ink-muted sm:block">
                {objectCount} object{objectCount === 1 ? '' : 's'} · rev {revision}
              </p>
            </div>
          </div>

          <div className="flex w-full shrink-0 items-center justify-between gap-1 sm:w-auto sm:justify-end sm:gap-2">
            <div className="flex items-center gap-0.5 sm:gap-1.5">
              {canWrite && (
                <div className="flex items-center gap-0.5 sm:gap-1" role="group" aria-label="History controls">
                  <button
                    type="button"
                    aria-label="Undo (Ctrl+Z)"
                    title="Undo (Ctrl+Z)"
                    disabled={!canUndo}
                    onClick={onUndo}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-full text-ink-secondary transition-colors hover:bg-nav-active/70 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender disabled:opacity-35 sm:h-8 sm:w-8"
                  >
                    <Undo2 className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                  </button>
                  <button
                    type="button"
                    aria-label="Redo (Ctrl+Shift+Z)"
                    title="Redo (Ctrl+Shift+Z)"
                    disabled={!canRedo}
                    onClick={onRedo}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-full text-ink-secondary transition-colors hover:bg-nav-active/70 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender disabled:opacity-35 sm:h-8 sm:w-8"
                  >
                    <Redo2 className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                  </button>
                </div>
              )}

              <button
                type="button"
                aria-label="Keyboard shortcuts (?)"
                title="Keyboard shortcuts (?)"
                onClick={onOpenShortcuts}
                className="hidden h-8 w-8 items-center justify-center rounded-full text-ink-secondary transition-colors hover:bg-nav-active/70 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender sm:inline-flex"
              >
                <Keyboard className="h-4 w-4" />
              </button>

              {onEnterPresentation && (
                <button
                  ref={presentButtonRef}
                  type="button"
                  aria-label="Present board (Shift+P)"
                  title="Present board (Shift+P)"
                  onClick={onEnterPresentation}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-full text-ink-secondary transition-colors hover:bg-nav-active/70 hover:text-accent-violet focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender sm:h-8 sm:w-8"
                >
                  <Play className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                </button>
              )}

              <button
                type="button"
                aria-label="Export board"
                title="Export PNG or PDF"
                onClick={onOpenExport}
                className="inline-flex h-7 w-7 items-center justify-center rounded-full text-ink-secondary transition-colors hover:bg-nav-active/70 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender sm:h-8 sm:w-8"
              >
                <Download className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
              </button>

              {canReadVersions && onToggleVersions && (
                <button
                  type="button"
                  aria-label="Version history"
                  aria-pressed={versionsOpen}
                  title="Version history"
                  onClick={onToggleVersions}
                  className={`inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender sm:h-8 sm:w-8 ${
                    versionsOpen
                      ? 'bg-nav-active text-accent-violet'
                      : 'text-ink-secondary hover:bg-nav-active/70 hover:text-ink-primary'
                  }`}
                >
                  <History className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                </button>
              )}

              <button
                type="button"
                aria-label="Toggle comments"
                aria-pressed={commentsOpen}
                title="Comments"
                onClick={onToggleComments}
                className={`relative inline-flex h-7 items-center gap-1 rounded-full px-1.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender sm:h-8 sm:px-2 ${
                  commentsOpen
                    ? 'bg-nav-active text-accent-violet'
                    : 'text-ink-secondary hover:bg-nav-active/70 hover:text-ink-primary'
                }`}
              >
                <MessageSquare className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                {openCommentCount > 0 && (
                  <span className="tabular-nums text-[11px]">{openCommentCount}</span>
                )}
              </button>

              <button
                type="button"
                aria-label="Sync latest changes"
                title="Sync latest changes"
                disabled={isSyncingDelta}
                onClick={onSyncLatest}
                className="inline-flex h-7 w-7 items-center justify-center rounded-full text-ink-secondary transition-colors hover:bg-nav-active/70 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender disabled:opacity-45 sm:h-8 sm:w-8"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isSyncingDelta ? 'animate-spin' : ''}`} />
              </button>
            </div>

            <div className="flex shrink-0 items-center gap-1 sm:gap-2">
              <SyncStatusBadge
                canWrite={canWrite}
                isArchived={isArchived}
                status={saveStatus}
                unsavedCount={unsavedCount}
                conflictCount={conflictCount}
                onRetry={onRetrySave}
              />
              <LivePresenceBadge connectionState={connectionState} onlineUsers={onlineUsers} />
            </div>
          </div>
        </header>
      )}

      {/* Full-bleed responsive canvas viewport */}
      <main className="relative min-h-0 flex-1 overflow-hidden touch-none">{children}</main>
    </div>
  );
}
