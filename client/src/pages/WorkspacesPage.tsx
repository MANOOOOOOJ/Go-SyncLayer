import { FolderSearch, Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { WorkspaceCard } from '../components/dashboard/WorkspaceCard';
import { Badge, Button, EmptyState, Modal, WorkspaceCover } from '../components/ui';
import { SAMPLE_WORKSPACES, type SampleWorkspace } from '../data/sampleDashboardData';
import { AppShellLayout } from '../layouts/AppShellLayout';

export function WorkspacesPage() {
  const [searchQuery, setSearchQuery] = useState('');
  const [visibilityFilter, setVisibilityFilter] = useState<'ALL' | 'PRIVATE' | 'TEAM' | 'PUBLIC'>('ALL');
  const [createOpen, setCreateOpen] = useState(false);
  const [selected, setSelected] = useState<SampleWorkspace | null>(null);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return SAMPLE_WORKSPACES.filter((ws) => {
      if (visibilityFilter !== 'ALL' && ws.visibility !== visibilityFilter) return false;
      if (!q) return true;
      return ws.name.toLowerCase().includes(q) || ws.description.toLowerCase().includes(q);
    });
  }, [searchQuery, visibilityFilter]);

  return (
    <AppShellLayout searchQuery={searchQuery} onSearchChange={setSearchQuery}>
      <div className="space-y-6">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl font-extrabold tracking-[-0.025em] text-ink-primary">
                My Workspaces
              </h1>
              <Badge tone="lavender">Sample UI · Phase 5 CRUD</Badge>
            </div>
            <p className="mt-1 text-sm text-ink-secondary">
              Preview workspace cards and filter controls. Real create, rename, delete, and invite
              links activate in Phase 5.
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

        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by visibility">
          {(['ALL', 'TEAM', 'PRIVATE', 'PUBLIC'] as const).map((filter) => (
            <button
              key={filter}
              type="button"
              onClick={() => setVisibilityFilter(filter)}
              className={
                visibilityFilter === filter
                  ? 'rounded-full bg-ink-primary px-4 py-1.5 text-xs font-semibold text-white'
                  : 'rounded-full border border-border-subtle bg-surface px-4 py-1.5 text-xs font-semibold text-ink-secondary hover:border-border-lavender hover:text-ink-primary'
              }
            >
              {filter === 'ALL' ? 'All' : filter.charAt(0) + filter.slice(1).toLowerCase()}
            </button>
          ))}
        </div>

        {filtered.length > 0 ? (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {filtered.map((ws) => (
              <WorkspaceCard key={ws.id} workspace={ws} onSelect={setSelected} />
            ))}
          </div>
        ) : (
          <EmptyState
            icon={<FolderSearch className="h-6 w-6" />}
            title="No sample workspaces found"
            description="Try adjusting your search or visibility filter."
            action={
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setSearchQuery('');
                  setVisibilityFilter('ALL');
                }}
              >
                Reset filters
              </Button>
            }
          />
        )}
      </div>

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        badge={<Badge tone="lavender">Scheduled · Phase 5</Badge>}
        title="Workspace creation activates in Phase 5"
        description="Real PostgreSQL-backed workspace creation, invitations, and role assignment connect once Phase 4 authentication and database migrations are complete."
        footer={
          <Button variant="primary" size="sm" onClick={() => setCreateOpen(false)}>
            Got it
          </Button>
        }
      />

      <Modal
        open={selected !== null}
        onClose={() => setSelected(null)}
        badge={<Badge tone="pink">Sample Preview</Badge>}
        title={selected?.name ?? ''}
        description={selected?.description}
        footer={
          <Button variant="primary" size="sm" onClick={() => setSelected(null)}>
            Close
          </Button>
        }
      >
        {selected && (
          <WorkspaceCover
            coverKey={selected.coverKey}
            visibility={selected.visibility}
            alt={`${selected.name} preview`}
          />
        )}
      </Modal>
    </AppShellLayout>
  );
}
