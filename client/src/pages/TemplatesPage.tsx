import { TEMPLATE_CATEGORIES, type TemplateDetailDTO, type WorkspaceDetailDTO } from '@synclayer/shared';
import { LayoutTemplate } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Badge, Button, Card, EmptyState, Modal, Skeleton, WorkspaceCover } from '../components/ui';
import { CreateWorkspaceModal } from '../components/workspaces/CreateWorkspaceModal';
import { TemplatePreviewSvg } from '../components/workspaces/TemplatePreviewSvg';
import { AppShellLayout } from '../layouts/AppShellLayout';
import { ApiClientError } from '../services/api';
import { fetchTemplates } from '../services/templateService';

export function TemplatesPage() {
  const navigate = useNavigate();
  const [templates, setTemplates] = useState<TemplateDetailDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [category, setCategory] = useState<string>('ALL');
  const [previewTemplate, setPreviewTemplate] = useState<TemplateDetailDTO | null>(null);
  const [createTemplateKey, setCreateTemplateKey] = useState<string | undefined>(undefined);
  const [createOpen, setCreateOpen] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetchTemplates(controller.signal)
      .then((list) => {
        if (!controller.signal.aborted) setTemplates(list);
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setError(err instanceof ApiClientError ? err.message : 'Unable to load templates.');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return templates.filter((t) => {
      if (category !== 'ALL' && t.category !== category) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.category.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q)
      );
    });
  }, [templates, category, searchQuery]);

  const handleUseTemplate = (key: string) => {
    setPreviewTemplate(null);
    setCreateTemplateKey(key);
    setCreateOpen(true);
  };

  const handleCreated = (ws: WorkspaceDetailDTO) => {
    navigate(`/workspaces/${ws.id}`);
  };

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
            <Badge tone="sky">{templates.length || 7} Starter Blueprints</Badge>
          </div>
          <p className="mt-1 text-sm text-ink-secondary">
            Preview starter layouts and launch a PostgreSQL-backed workspace with pre-populated
            board objects.
          </p>
        </div>

        <div className="flex flex-wrap gap-2" role="group" aria-label="Filter templates by category">
          {(['ALL', ...TEMPLATE_CATEGORIES] as const).map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategory(cat)}
              className={
                category === cat
                  ? 'rounded-full bg-ink-primary px-4 py-1.5 text-xs font-semibold text-white'
                  : 'rounded-full border border-border-subtle bg-surface px-4 py-1.5 text-xs font-semibold text-ink-secondary hover:border-border-lavender hover:text-ink-primary'
              }
            >
              {cat === 'ALL' ? 'All' : cat}
            </button>
          ))}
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
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-64 rounded-2xl" />
            ))}
          </div>
        ) : filtered.length > 0 ? (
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
                  <p className="mt-2 text-[11px] text-ink-muted">
                    {template.objectCount} starter objects
                  </p>
                  <div className="mt-3.5 flex gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setPreviewTemplate(template)}
                      className="flex-1"
                    >
                      Preview
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => handleUseTemplate(template.key)}
                      className="flex-1"
                    >
                      Use template
                    </Button>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        ) : (
          <EmptyState
            icon={<LayoutTemplate className="h-6 w-6" />}
            title="No matching templates"
            description="Reset the search or category filter to browse all starter templates."
            action={
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setSearchQuery('');
                  setCategory('ALL');
                }}
              >
                Reset filters
              </Button>
            }
          />
        )}
      </div>

      <Modal
        open={previewTemplate !== null}
        onClose={() => setPreviewTemplate(null)}
        maxWidthClass="max-w-2xl"
        badge={<Badge tone="sky">{previewTemplate?.category}</Badge>}
        title={previewTemplate?.name ?? ''}
        description={previewTemplate?.description}
        footer={
          previewTemplate && (
            <>
              <Button variant="secondary" size="sm" onClick={() => setPreviewTemplate(null)}>
                Close
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => handleUseTemplate(previewTemplate.key)}
              >
                Use template
              </Button>
            </>
          )
        }
      >
        {previewTemplate && <TemplatePreviewSvg blueprints={previewTemplate.blueprints} />}
      </Modal>

      <CreateWorkspaceModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={handleCreated}
        defaultTemplateKey={createTemplateKey}
      />
    </AppShellLayout>
  );
}
