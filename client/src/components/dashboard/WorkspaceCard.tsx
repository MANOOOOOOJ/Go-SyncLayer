import type { WorkspaceSummaryDTO } from '@synclayer/shared';
import { AnimatePresence, motion } from 'framer-motion';
import { Archive, ArchiveRestore, ExternalLink, MoreHorizontal, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useClickOutside } from '../../hooks/useClickOutside';
import { Card, WorkspaceCover } from '../ui';

interface WorkspaceCardProps {
  workspace: WorkspaceSummaryDTO;
  onArchiveToggle?: (workspace: WorkspaceSummaryDTO) => void;
  onDelete?: (workspace: WorkspaceSummaryDTO) => void;
  readOnly?: boolean;
}

function formatRelativeTime(iso: string): string {
  const diffMs = Math.max(0, Date.now() - new Date(iso).getTime());
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export function WorkspaceCard({
  workspace,
  onArchiveToggle,
  onDelete,
  readOnly = false,
}: WorkspaceCardProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useClickOutside(menuRef, menuOpen, () => setMenuOpen(false));

  const isOwner = workspace.myRole === 'OWNER' && !readOnly;
  const rel = formatRelativeTime(workspace.updatedAt);
  const subtitle =
    workspace.visibility === 'PRIVATE'
      ? `Private • ${rel}`
      : workspace.visibility === 'PUBLIC'
        ? `Public • ${rel}`
        : `${workspace.memberCount} member${workspace.memberCount === 1 ? '' : 's'} • ${rel}`;

  return (
    <Card interactive className="group relative p-2.5">
      <Link
        to={`/workspaces/${workspace.id}`}
        className="block w-full focus-visible:rounded-xl"
      >
        <WorkspaceCover
          coverKey={workspace.coverKey}
          imageSrc={workspace.coverUrl}
          visibility={workspace.visibility}
          alt={`${workspace.name} workspace cover`}
        />
      </Link>

      <div className="flex items-start justify-between gap-1 px-1 pt-3 pb-1">
        <Link
          to={`/workspaces/${workspace.id}`}
          className="min-w-0 flex-1 focus-visible:rounded-lg"
        >
          <h3 className="truncate text-[14.5px] font-bold text-ink-primary">{workspace.name}</h3>
          <p className="mt-0.5 truncate text-[11px] text-ink-muted">
            {workspace.isArchived ? `Archived • ${rel}` : subtitle}
          </p>
        </Link>

        {!readOnly && (
          <div ref={menuRef} className="relative shrink-0">
            <button
              type="button"
              aria-label={`More options for ${workspace.name}`}
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((prev) => !prev)}
              className="inline-flex h-6 w-6 items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-nav-active/80 hover:text-ink-primary"
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>

            <AnimatePresence>
              {menuOpen && (
                <motion.div
                  role="menu"
                  initial={{ opacity: 0, y: 4, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 4, scale: 0.96 }}
                  transition={{ duration: 0.14 }}
                  className="absolute right-0 bottom-8 z-30 w-44 rounded-2xl border border-border-subtle bg-surface p-1.5 shadow-soft"
                >
                  <Link
                    role="menuitem"
                    to={`/workspaces/${workspace.id}`}
                    onClick={() => setMenuOpen(false)}
                    className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-ink-secondary hover:bg-nav-active/65 hover:text-ink-primary"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>Open workspace</span>
                  </Link>
                  {isOwner && onArchiveToggle && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        onArchiveToggle(workspace);
                      }}
                      className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-ink-secondary hover:bg-nav-active/65 hover:text-ink-primary"
                    >
                      {workspace.isArchived ? (
                        <>
                          <ArchiveRestore className="h-3.5 w-3.5" />
                          <span>Restore</span>
                        </>
                      ) : (
                        <>
                          <Archive className="h-3.5 w-3.5" />
                          <span>Archive</span>
                        </>
                      )}
                    </button>
                  )}
                  {isOwner && onDelete && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        onDelete(workspace);
                      }}
                      className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-[#be123c] hover:bg-[#fff1f2]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Delete</span>
                    </button>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        )}
      </div>
    </Card>
  );
}
