import { STARTER_TEMPLATES, type WorkspaceSummaryDTO } from '@synclayer/shared';
import { Compass, Search } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { WorkspaceCard } from '../components/dashboard/WorkspaceCard';
import { Badge, Button, EmptyState, Skeleton } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { AppShellLayout } from '../layouts/AppShellLayout';
import { MarketingLayout } from '../layouts/MarketingLayout';
import { ApiClientError } from '../services/api';
import { fetchExploreWorkspaces } from '../services/workspaceService';

export function ExplorePage() {
  const { isAuthenticated } = useAuth();
  const [searchQuery, setSearchQuery] = useState('');
  const [templateKey, setTemplateKey] = useState('');
  const [sort, setSort] = useState<'updated' | 'members' | 'newest'>('updated');
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<WorkspaceSummaryDTO[]>([]);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetchExploreWorkspaces(
          {
            q: searchQuery.trim() || undefined,
            templateKey: templateKey || undefined,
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
          setError(
            err instanceof ApiClientError ? err.message : 'Unable to load public workspaces.',
          );
        }
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [searchQuery, templateKey, sort, page],
  );

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => void load(controller.signal), searchQuery ? 200 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [load, searchQuery]);

  const body = (
    <div className="space-y-6">
      <div>
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-2xl font-extrabold tracking-[-0.025em] text-ink-primary">Explore</h1>
          <Badge tone="sky">Public · Read-Only</Badge>
        </div>
        <p className="mt-1 text-sm text-ink-secondary">
          Discover active public workspaces. Private, team, and archived boards never appear here.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        {!isAuthenticated && (
          <div className="relative flex-1 min-w-[220px]">
            <Search className="pointer-events-none absolute top-1/2 left-4 h-4 w-4 -translate-y-1/2 text-ink-muted" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setPage(1);
              }}
              placeholder="Search public workspaces..."
              aria-label="Search public workspaces"
              className="h-10 w-full rounded-full border border-border-subtle bg-surface pr-4 pl-11 text-sm text-ink-primary shadow-pill focus:border-border-lavender focus:outline-none"
            />
          </div>
        )}

        <select
          aria-label="Filter by template"
          value={templateKey}
          onChange={(e) => {
            setTemplateKey(e.target.value);
            setPage(1);
          }}
          className="h-10 rounded-full border border-border-subtle bg-surface px-4 text-xs font-semibold text-ink-primary shadow-pill"
        >
          <option value="">All templates</option>
          {STARTER_TEMPLATES.map((t) => (
            <option key={t.key} value={t.key}>
              {t.name}
            </option>
          ))}
        </select>

        <select
          aria-label="Sort public workspaces"
          value={sort}
          onChange={(e) => {
            setSort(e.target.value as 'updated' | 'members' | 'newest');
            setPage(1);
          }}
          className="h-10 rounded-full border border-border-subtle bg-surface px-4 text-xs font-semibold text-ink-primary shadow-pill"
        >
          <option value="updated">Recently updated</option>
          <option value="members">Most members</option>
          <option value="newest">Newest</option>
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
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-48 rounded-2xl" />
          ))}
        </div>
      ) : items.length > 0 ? (
        <>
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {items.map((ws) => (
              <WorkspaceCard key={ws.id} workspace={ws} readOnly />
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
          icon={<Compass className="h-6 w-6" />}
          title="No public workspaces yet"
          description={
            searchQuery.trim() || templateKey
              ? 'Try clearing your search or template filter.'
              : 'When an owner sets a workspace to PUBLIC, it will appear here read-only.'
          }
          action={
            (searchQuery.trim() || templateKey) && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setSearchQuery('');
                  setTemplateKey('');
                  setPage(1);
                }}
              >
                Clear filters
              </Button>
            )
          }
        />
      )}
    </div>
  );

  if (isAuthenticated) {
    return (
      <AppShellLayout
        searchQuery={searchQuery}
        onSearchChange={(v) => {
          setSearchQuery(v);
          setPage(1);
        }}
        searchPlaceholder="Search public workspaces... (⌘ + K)"
      >
        {body}
      </AppShellLayout>
    );
  }

  return (
    <MarketingLayout>
      <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6 lg:px-8">{body}</div>
    </MarketingLayout>
  );
}
