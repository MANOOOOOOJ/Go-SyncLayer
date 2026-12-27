import { Compass } from 'lucide-react';
import { useState } from 'react';
import { WorkspaceCard } from '../components/dashboard/WorkspaceCard';
import { Badge, Button, EmptyState, Modal } from '../components/ui';
import { SAMPLE_WORKSPACES, type SampleWorkspace } from '../data/sampleDashboardData';
import { AppShellLayout } from '../layouts/AppShellLayout';

export function ExplorePage() {
  const [searchQuery, setSearchQuery] = useState('');
  const [selected, setSelected] = useState<SampleWorkspace | null>(null);

  const publicSamples = SAMPLE_WORKSPACES.filter((ws) =>
    searchQuery.trim()
      ? ws.name.toLowerCase().includes(searchQuery.trim().toLowerCase())
      : ws.visibility === 'PUBLIC' || ws.visibility === 'TEAM',
  );

  return (
    <AppShellLayout searchQuery={searchQuery} onSearchChange={setSearchQuery}>
      <div className="space-y-6">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-extrabold tracking-[-0.025em] text-ink-primary">
              Explore
            </h1>
            <Badge tone="pink">Sample Discovery · Phase 5</Badge>
          </div>
          <p className="mt-1 text-sm text-ink-secondary">
            Sample community-style boards. Live public workspace browsing activates in Phase 5.
          </p>
        </div>

        {publicSamples.length > 0 ? (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {publicSamples.map((ws) => (
              <WorkspaceCard key={ws.id} workspace={ws} onSelect={setSelected} />
            ))}
          </div>
        ) : (
          <EmptyState
            icon={<Compass className="h-6 w-6" />}
            title="No sample boards match your search"
            description="Reset your query to preview public SyncLayer boards."
            action={
              <Button variant="secondary" size="sm" onClick={() => setSearchQuery('')}>
                Clear search
              </Button>
            }
          />
        )}
      </div>

      <Modal
        open={selected !== null}
        onClose={() => setSelected(null)}
        badge={<Badge tone="pink">Sample Preview</Badge>}
        title={selected?.name ?? ''}
        description="Read-only public workspace viewing through the Konva canvas arrives in Phases 5–7."
        footer={
          <Button variant="primary" size="sm" onClick={() => setSelected(null)}>
            Close
          </Button>
        }
      />
    </AppShellLayout>
  );
}
