import type { WorkspaceDetailDTO, WorkspaceSummaryDTO } from '@synclayer/shared';
import { ArrowRight, FolderPlus, Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { CollaboratorsPanel } from '../components/dashboard/CollaboratorsPanel';
import { DashboardHero } from '../components/dashboard/DashboardHero';
import { QuickActionsBar } from '../components/dashboard/QuickActionsBar';
import { RealtimeBanner } from '../components/dashboard/RealtimeBanner';
import { RecentActivityPanel } from '../components/dashboard/RecentActivityPanel';
import { WorkspaceCard } from '../components/dashboard/WorkspaceCard';
import { Badge, Button, EmptyState, Modal, Skeleton } from '../components/ui';
import { CreateWorkspaceModal } from '../components/workspaces/CreateWorkspaceModal';
import { SAMPLE_ACTIVITIES, SAMPLE_COLLABORATORS } from '../data/sampleDashboardData';
import { AppShellLayout } from '../layouts/AppShellLayout';
import { ApiClientError } from '../services/api';
import {
  deleteWorkspace,
  fetchWorkspaces,
  updateWorkspace,
} from '../services/workspaceService';

export function DashboardPage() {
  const navigate = useNavigate();
  const [searchQuery, setSearchQuery] = useState('');
  const [workspaces, setWorkspaces] = useState<WorkspaceSummaryDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<WorkspaceSummaryDTO | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadWorkspaces = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetchWorkspaces(
          { q: searchQuery.trim() || undefined, archived: false, sort: 'updated', limit: 4 },
          signal,
        );
        if (!signal?.aborted) setWorkspaces(res.items);
      } catch (err) {
        if (!signal?.aborted) {
          setError(err instanceof ApiClientError ? err.message : 'Unable to load workspaces.');
        }
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [searchQuery],
  );

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => void loadWorkspaces(controller.signal), searchQuery ? 200 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [loadWorkspaces, searchQuery]);

  const handleCreated = (created: WorkspaceDetailDTO) => {
    navigate(`/workspaces/${created.id}`);
  };

  const handleArchiveToggle = async (ws: WorkspaceSummaryDTO) => {
    try {
      await updateWorkspace(ws.id, { isArchived: !ws.isArchived });
      await loadWorkspaces();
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
      await loadWorkspaces();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to delete workspace.');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <AppShellLayout searchQuery={searchQuery} onSearchChange={setSearchQuery}>
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_268px]">
        {/* Center Column */}
        <div className="min-w-0 space-y-6">
          <DashboardHero onCreateWorkspace={() => setCreateOpen(true)} />
          <QuickActionsBar onCreateWorkspace={() => setCreateOpen(true)} />

          {/* Your Workspaces (PostgreSQL backed) */}
          <section aria-labelledby="workspaces-heading">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <h2
                  id="workspaces-heading"
                  className="text-lg font-extrabold tracking-[-0.02em] text-ink-primary sm:text-[20px]"
                >
                  Your Workspaces
                </h2>
                <Badge tone="mint" withDot className="text-[11px]">
                  Live DB
                </Badge>
              </div>
              <Link
                to="/workspaces"
                className="inline-flex items-center gap-1 text-sm font-semibold text-ink-primary transition-colors hover:text-accent-violet"
              >
                <span>View all</span>
                <ArrowRight className="h-4 w-4" />
              </Link>
            </div>

            {error && (
              <div
                role="alert"
                className="mt-4 rounded-2xl border border-[#fecdd3] bg-[#fff1f2] px-4 py-3 text-xs font-medium text-[#be123c]"
              >
                {error}
              </div>
            )}

            {loading ? (
              <div className="mt-4 grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
                {[0, 1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-44 rounded-2xl" />
                ))}
              </div>
            ) : workspaces.length > 0 ? (
              <div className="mt-4 grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
                {workspaces.map((ws) => (
                  <WorkspaceCard
                    key={ws.id}
                    workspace={ws}
                    onArchiveToggle={handleArchiveToggle}
                    onDelete={setDeleteTarget}
                  />
                ))}
              </div>
            ) : (
              <EmptyState
                className="mt-4"
                icon={<FolderPlus className="h-6 w-6" />}
                title={searchQuery.trim() ? 'No matching workspaces' : 'No workspaces yet'}
                description={
                  searchQuery.trim()
                    ? `No workspaces matched "${searchQuery}". Clear your search to see your boards.`
                    : 'Create your first real PostgreSQL workspace from scratch or a starter template.'
                }
                action={
                  searchQuery.trim() ? (
                    <Button variant="secondary" size="sm" onClick={() => setSearchQuery('')}>
                      Clear search
                    </Button>
                  ) : (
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
          </section>

          <RealtimeBanner />
        </div>

        {/* Right Panel (explicitly sample UI until Phases 8–9) */}
        <aside aria-label="Collaborators and recent activity" className="space-y-5">
          <CollaboratorsPanel collaborators={SAMPLE_COLLABORATORS} />
          <RecentActivityPanel activities={SAMPLE_ACTIVITIES} />
        </aside>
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
