import { ArrowRight, FolderSearch } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { CollaboratorsPanel } from '../components/dashboard/CollaboratorsPanel';
import { DashboardHero } from '../components/dashboard/DashboardHero';
import { QuickActionsBar } from '../components/dashboard/QuickActionsBar';
import { RealtimeBanner } from '../components/dashboard/RealtimeBanner';
import { RecentActivityPanel } from '../components/dashboard/RecentActivityPanel';
import { WorkspaceCard } from '../components/dashboard/WorkspaceCard';
import { Badge, Button, EmptyState, Modal, WorkspaceCover } from '../components/ui';
import {
  SAMPLE_ACTIVITIES,
  SAMPLE_COLLABORATORS,
  SAMPLE_WORKSPACES,
  type SampleWorkspace,
} from '../data/sampleDashboardData';
import { AppShellLayout } from '../layouts/AppShellLayout';

export function DashboardPage() {
  const [searchQuery, setSearchQuery] = useState('');
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [selectedWorkspace, setSelectedWorkspace] = useState<SampleWorkspace | null>(null);

  const filteredWorkspaces = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return SAMPLE_WORKSPACES;
    return SAMPLE_WORKSPACES.filter(
      (ws) =>
        ws.name.toLowerCase().includes(q) ||
        ws.category.toLowerCase().includes(q) ||
        ws.visibility.toLowerCase().includes(q),
    );
  }, [searchQuery]);

  return (
    <AppShellLayout searchQuery={searchQuery} onSearchChange={setSearchQuery}>
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_268px]">
        {/* Center Column */}
        <div className="min-w-0 space-y-6">
          <DashboardHero onCreateWorkspace={() => setCreateModalOpen(true)} />

          <QuickActionsBar onCreateWorkspace={() => setCreateModalOpen(true)} />

          {/* Your Workspaces */}
          <section aria-labelledby="workspaces-heading">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <h2
                  id="workspaces-heading"
                  className="text-lg font-extrabold tracking-[-0.02em] text-ink-primary sm:text-[20px]"
                >
                  Your Workspaces
                </h2>
                <Badge tone="neutral" className="text-[11px]">
                  Sample data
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

            {filteredWorkspaces.length > 0 ? (
              <div className="mt-4 grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
                {filteredWorkspaces.map((ws) => (
                  <WorkspaceCard
                    key={ws.id}
                    workspace={ws}
                    onSelect={setSelectedWorkspace}
                  />
                ))}
              </div>
            ) : (
              <EmptyState
                className="mt-4"
                icon={<FolderSearch className="h-6 w-6" />}
                title="No matching sample workspaces"
                description={`No workspaces matched "${searchQuery}". Clear your search to see the sample boards again.`}
                action={
                  <Button variant="secondary" size="sm" onClick={() => setSearchQuery('')}>
                    Clear search
                  </Button>
                }
              />
            )}
          </section>

          <RealtimeBanner />
        </div>

        {/* Right Panel */}
        <aside aria-label="Collaborators and recent activity" className="space-y-5">
          <CollaboratorsPanel collaborators={SAMPLE_COLLABORATORS} />
          <RecentActivityPanel activities={SAMPLE_ACTIVITIES} />
        </aside>
      </div>

      {/* Honest Create Workspace preview modal */}
      <Modal
        open={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        badge={<Badge tone="lavender">Scheduled · Phase 5</Badge>}
        title="Workspace creation activates in Phase 5"
        description="To avoid faking persistence, creating real workspaces is deferred until PostgreSQL & authentication (Phase 4) and Workspace CRUD APIs (Phase 5) are connected."
        footer={
          <Button variant="primary" size="sm" onClick={() => setCreateModalOpen(false)}>
            Understood
          </Button>
        }
      />

      {/* Selected Sample Workspace preview modal */}
      <Modal
        open={selectedWorkspace !== null}
        onClose={() => setSelectedWorkspace(null)}
        badge={<Badge tone="pink">Sample Preview · No DB</Badge>}
        title={selectedWorkspace?.name ?? ''}
        description={selectedWorkspace?.description}
        footer={
          <Button variant="primary" size="sm" onClick={() => setSelectedWorkspace(null)}>
            Close preview
          </Button>
        }
      >
        {selectedWorkspace && (
          <div className="space-y-3">
            <WorkspaceCover
              coverKey={selectedWorkspace.coverKey}
              visibility={selectedWorkspace.visibility}
              alt={`${selectedWorkspace.name} cover preview`}
            />
            <div className="flex flex-wrap gap-2 text-xs text-ink-secondary">
              <Badge tone="neutral">{selectedWorkspace.category}</Badge>
              <Badge tone="neutral">{selectedWorkspace.visibility}</Badge>
              <Badge tone="neutral">{selectedWorkspace.memberCount} members (sample)</Badge>
            </div>
            <p className="text-xs text-ink-muted">
              The live collaborative Konva whiteboard activates in Phases 6–7.
            </p>
          </div>
        )}
      </Modal>
    </AppShellLayout>
  );
}
