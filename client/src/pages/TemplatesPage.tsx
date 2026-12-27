import { STARTER_TEMPLATES } from '@synclayer/shared';
import { useMemo, useState } from 'react';
import { Badge, Button, Card, EmptyState, Modal, WorkspaceCover } from '../components/ui';
import { AppShellLayout } from '../layouts/AppShellLayout';
import { LayoutTemplate } from 'lucide-react';

export function TemplatesPage() {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTemplate, setSelectedTemplate] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return STARTER_TEMPLATES;
    return STARTER_TEMPLATES.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.category.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q),
    );
  }, [searchQuery]);

  return (
    <AppShellLayout
      searchQuery={searchQuery}
      onSearchChange={setSearchQuery}
      searchPlaceholder="Search templates... (⌘ + K)"
    >
      <div className="space-y-6">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-extrabold tracking-[-0.025em] text-ink-primary">
              Templates
            </h1>
            <Badge tone="sky">7 Catalog Templates · Phase 5 Creation</Badge>
          </div>
          <p className="mt-1 text-sm text-ink-secondary">
            Loaded from <code className="rounded bg-card-tint px-1.5 py-0.5 text-xs">@synclayer/shared</code>.
            Creating live boards from templates activates in Phase 5.
          </p>
        </div>

        {filtered.length > 0 ? (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {filtered.map((template) => (
              <Card key={template.key} interactive className="group flex flex-col p-3.5">
                <WorkspaceCover
                  coverKey={template.coverKey}
                  visibility="TEAM"
                  alt={`${template.name} template preview`}
                />
                <div className="flex flex-1 flex-col px-1 pt-3.5 pb-1">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="truncate text-[15px] font-bold text-ink-primary">
                      {template.name}
                    </h2>
                    <Badge tone="neutral" className="shrink-0 px-2 py-0.5 text-[10px]">
                      {template.category}
                    </Badge>
                  </div>
                  <p className="mt-1.5 flex-1 text-xs leading-relaxed text-ink-secondary">
                    {template.description}
                  </p>
                  <Button
                    variant="soft"
                    size="sm"
                    onClick={() => setSelectedTemplate(template.name)}
                    className="mt-4 w-full"
                  >
                    Preview template
                  </Button>
                </div>
              </Card>
            ))}
          </div>
        ) : (
          <EmptyState
            icon={<LayoutTemplate className="h-6 w-6" />}
            title="No matching templates"
            description="Clear the search box to browse all 7 SyncLayer starter templates."
            action={
              <Button variant="secondary" size="sm" onClick={() => setSearchQuery('')}>
                Clear search
              </Button>
            }
          />
        )}
      </div>

      <Modal
        open={selectedTemplate !== null}
        onClose={() => setSelectedTemplate(null)}
        badge={<Badge tone="sky">Scheduled · Phase 5</Badge>}
        title={selectedTemplate ?? 'Template preview'}
        description="Template instantiation into real PostgreSQL workspaces and starter Konva canvas objects will be wired up in Phases 5–6."
        footer={
          <Button variant="primary" size="sm" onClick={() => setSelectedTemplate(null)}>
            Close
          </Button>
        }
      />
    </AppShellLayout>
  );
}
