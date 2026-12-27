import { AnimatePresence, motion } from 'framer-motion';
import { Copy, Info, MoreHorizontal, Settings2 } from 'lucide-react';
import { useRef, useState } from 'react';
import type { SampleWorkspace } from '../../data/sampleDashboardData';
import { useClickOutside } from '../../hooks/useClickOutside';
import { Card, WorkspaceCover } from '../ui';

interface WorkspaceCardProps {
  workspace: SampleWorkspace;
  onSelect: (workspace: SampleWorkspace) => void;
}

export function WorkspaceCard({ workspace, onSelect }: WorkspaceCardProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useClickOutside(menuRef, menuOpen, () => setMenuOpen(false));

  const subtitle =
    workspace.visibility === 'PRIVATE'
      ? `Private • ${workspace.updatedLabel}`
      : workspace.visibility === 'PUBLIC'
        ? `Public • ${workspace.updatedLabel}`
        : `${workspace.memberCount} members • ${workspace.updatedLabel}`;

  const handleCopyPreview = () => {
    setCopied(true);
    setTimeout(() => {
      setCopied(false);
      setMenuOpen(false);
    }, 900);
  };

  return (
    <Card interactive className="group relative p-2.5">
      <button
        type="button"
        onClick={() => onSelect(workspace)}
        className="block w-full text-left focus-visible:rounded-xl"
      >
        <WorkspaceCover
          coverKey={workspace.coverKey}
          visibility={workspace.visibility}
          alt={`${workspace.name} workspace cover`}
        />
      </button>

      <div className="flex items-start justify-between gap-1 px-1 pt-3 pb-1">
        <button
          type="button"
          onClick={() => onSelect(workspace)}
          className="min-w-0 flex-1 text-left focus-visible:rounded-lg"
        >
          <h3 className="truncate text-[14.5px] font-bold text-ink-primary">{workspace.name}</h3>
          <p className="mt-0.5 truncate text-[11px] text-ink-muted">{subtitle}</p>
        </button>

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
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    onSelect(workspace);
                  }}
                  className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-ink-secondary hover:bg-nav-active/65 hover:text-ink-primary"
                >
                  <Info className="h-3.5 w-3.5" />
                  <span>Preview details</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={handleCopyPreview}
                  className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-ink-secondary hover:bg-nav-active/65 hover:text-ink-primary"
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span>{copied ? 'Preview note ready' : 'Share (Phase 5)'}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled
                  className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-ink-muted opacity-65"
                >
                  <Settings2 className="h-3.5 w-3.5" />
                  <span>Rename / Delete (P5)</span>
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </Card>
  );
}
