import type {
  WorkspaceDetailDTO,
  WorkspaceSummaryDTO,
  WorkspaceVisibility,
} from '@synclayer/shared';
import { FolderSearch, Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { WorkspaceCard } from '../components/dashboard/WorkspaceCard';
import { Badge, Button, EmptyState, Modal, Skeleton } from '../components/ui';
import { CreateWorkspaceModal } from '../components/workspaces/CreateWorkspaceModal';
import { AppShellLayout } from '../layouts/AppShellLayout';
import { ApiClientError } from '../services/api';
import {
  deleteWorkspace,
  fetchWorkspaces,
  updateWorkspace,
} from '../services/workspaceService';

export function WorkspacesPage() {
  const navigate = useNavigate();
  const [searchQuery, setSearchQuery] = useState('');
  const [visibility, setVisibility] = useState<'ALL' | WorkspaceVisibility>('ALL');
  const [archivedTab, setArchivedTab] = useState(false);
  const [sort, setSort] = useState<'updated' | 'created' | 'name'>('updated');
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<WorkspaceSummaryDTO[]>([]);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<WorkspaceSummaryDTO | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetchWorkspaces(
          {
            q: searchQuery.trim() || undefined,
            visibility: visibility === 'ALL' ? undefined : visibility,
            archived: archivedTab,
            sort,
            page,
            limit: 12,
          },
          signal,
        );
        if (!signal?.aborted) {
          setItems(res.items);
          setTotalPages(res.totalPages);
        }
      } catch (err) {
        if (!signal?.aborted) {
          setError(err instanceof ApiClientError ? err.message : 'Unable to load workspaces.');
        }
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [searchQuery, visibility, archivedTab, sort, page],
  );

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => void load(controller.signal), searchQuery ? 200 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [load, searchQuery]);

  const handleCreated = (ws: WorkspaceDetailDTO) => {
    navigate(`/workspaces/${ws.id}`);
  };

  const handleArchiveToggle = async (ws: WorkspaceSummaryDTO) => {
    try {
      await updateWorkspace(ws.id, { isArchived: !ws.isArchived });
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to update workspace.');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteWorkspace(deleteTarget.id);
      setDeleteTarget(null);
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to delete workspace.');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <AppShellLayout searchQuery={searchQuery} onSearchChange={(v) => { setSearchQuery(v); setPage(1); }}>
      <div className="space-y-6">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-2xl font-extrabold tracking-[-0.025em] text-ink-primary">
                My Workspaces
              </h1>
              <Badge tone="mint" withDot>
                PostgreSQL Persisted
              </Badge>
            </div>
            <p className="mt-1 text-sm text-ink-secondary">
              Create, filter, archive, and manage workspaces you own or joined.
            </p>
          </div>
          <Button
            variant="primary"
            size="md"
            leftIcon={<Plus className="h-4 w-4" />}
            onClick={() => setCreateOpen(true)}
          >
            Create Workspace
          </Button>
        </div>

        {/* Filters */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {(['ALL', 'TEAM', 'PRIVATE', 'PUBLIC'] as const).map((filter) => (
              <button
                key={filter}
                type="button"
                onClick={() => {
                  setVisibility(filter);
                  setPage(1);
                }}
                className={
                  visibility === filter
                    ? 'rounded-full bg-ink-primary px-4 py-1.5 text-xs font-semibold text-white'
                    : 'rounded-full border border-border-subtle bg-surface px-4 py-1.5 text-xs font-semibold text-ink-secondary hover:border-border-lavender hover:text-ink-primary'
                }
              >
                {filter === 'ALL' ? 'All' : filter.charAt(0) + filter.slice(1).toLowerCase()}
              </button>
            ))}

            <button
              type="button"
              onClick={() => {
                setArchivedTab((prev) => !prev);
                setPage(1);
              }}
              className={
                archivedTab
                  ? 'rounded-full border border-border-lavender bg-card-tint px-4 py-1.5 text-xs font-semibold text-accent-violet'
                  : 'rounded-full border border-border-subtle bg-surface px-4 py-1.5 text-xs font-semibold text-ink-secondary hover:border-border-lavender'
              }
            >
              {archivedTab ? 'Showing Archived' : 'Active Only'}
            </button>
          </div>

          <select
            aria-label="Sort workspaces"
            value={sort}
            onChange={(e) => {
              setSort(e.target.value as 'updated' | 'created' | 'name');
              setPage(1);
            }}
            className="h-9 rounded-full border border-border-subtle bg-surface px-4 text-xs font-semibold text-ink-primary shadow-pill"
          >
            <option value="updated">Recently updated</option>
            <option value="created">Newest created</option>
            <option value="name">Name (A–Z)</option>
          </select>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-2xl border border-[#fecdd3] bg-[#fff1f2] px-4 py-3 text-xs font-medium text-[#be123c]"
          >
            {error}
          </div>
        )}

        {loading ? (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-48 rounded-2xl" />
            ))}
          </div>
        ) : items.length > 0 ? (
          <>
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
              {items.map((ws) => (
                <WorkspaceCard
                  key={ws.id}
                  workspace={ws}
                  onArchiveToggle={handleArchiveToggle}
                  onDelete={setDeleteTarget}
                />
              ))}
            </div>
            {totalPages > 1 && (
              <div className="flex items-center justify-center gap-3 pt-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => p - 1)}
                >
                  Previous
                </Button>
                <span className="text-xs font-semibold text-ink-secondary tabular-nums">
                  Page {page} of {totalPages}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Next
                </Button>
              </div>
            )}
          </>
        ) : (
          <EmptyState
            icon={<FolderSearch className="h-6 w-6" />}
            title={archivedTab ? 'No archived workspaces' : 'No workspaces found'}
            description={
              archivedTab
                ? 'Archived workspaces you belong to will appear here.'
                : 'Create a new workspace or reset your filters.'
            }
            action={
              !archivedTab && (
                <Button
                  variant="primary"
                  size="sm"
                  leftIcon={<Plus className="h-3.5 w-3.5" />}
                  onClick={() => setCreateOpen(true)}
                >
                  Create Workspace
                </Button>
              )
            }
          />
        )}
      </div>

      <CreateWorkspaceModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={handleCreated}
      />

      <Modal
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        badge={<Badge tone="pink">Permanent Delete</Badge>}
        title={`Delete "${deleteTarget?.name ?? ''}"?`}
        description="This permanently removes the workspace, its documents, canvas objects, members, invitations, and activity logs."
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={deleting}
              onClick={handleConfirmDelete}
              className="bg-[#be123c] hover:bg-[#9f1239]"
            >
              {deleting ? 'Deleting...' : 'Delete permanently'}
            </Button>
          </>
        }
      />
    </AppShellLayout>
  );
}
