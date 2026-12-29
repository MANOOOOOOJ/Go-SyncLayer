import {
  WORKSPACE_COVER_KEYS,
  WORKSPACE_VISIBILITIES,
  type InvitationDTO,
  type WorkspaceCoverKey,
  type WorkspaceDetailDTO,
  type WorkspaceMemberDTO,
  type WorkspaceVisibility,
} from '@synclayer/shared';
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  FileText,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { PastelCoverArt } from '../components/illustrations/PastelCoverArt';
import { Badge, Button, ButtonLink, Card, Input, Modal, Skeleton, Textarea, WorkspaceCover } from '../components/ui';
import { WorkspaceInvitationsTab } from '../components/workspaces/WorkspaceInvitationsTab';
import { WorkspaceMembersTab } from '../components/workspaces/WorkspaceMembersTab';
import { useAuth } from '../context/AuthContext';
import { AppShellLayout } from '../layouts/AppShellLayout';
import { MarketingLayout } from '../layouts/MarketingLayout';
import { ApiClientError } from '../services/api';
import { fetchWorkspaceInvitations } from '../services/invitationService';
import {
  deleteWorkspace,
  fetchWorkspaceDetail,
  fetchWorkspaceMembers,
  updateWorkspace,
} from '../services/workspaceService';
import { cn } from '../utils/cn';

type TabId = 'overview' | 'members' | 'invitations';

export function WorkspaceDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { isAuthenticated, user } = useAuth();
  const currentUserId = user?.id ?? null;
  const navigate = useNavigate();

  const [workspace, setWorkspace] = useState<WorkspaceDetailDTO | null>(null);
  const [members, setMembers] = useState<WorkspaceMemberDTO[]>([]);
  const [invitations, setInvitations] = useState<InvitationDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<TabId>('overview');

  // Owner edit state
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [coverKey, setCoverKey] = useState<WorkspaceCoverKey>('design-pink');
  const [visibility, setVisibility] = useState<WorkspaceVisibility>('TEAM');
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const loadAll = useCallback(
    async (signal?: AbortSignal, options?: { silent?: boolean }) => {
      if (!id) return;
      const silent = options?.silent === true;
      if (!silent) {
        setLoading(true);
        setError(null);
      }
      try {
        const detail = await fetchWorkspaceDetail(id, signal);
        if (signal?.aborted) return;
        setWorkspace(detail);
        setName(detail.name);
        setDescription(detail.description ?? '');
        setCoverKey(detail.coverKey as WorkspaceCoverKey);
        setVisibility(detail.visibility);

        if (detail.myRole) {
          const memberList = await fetchWorkspaceMembers(id, signal);
          if (!signal?.aborted) setMembers(memberList);

          if (detail.myRole === 'OWNER') {
            const inviteList = await fetchWorkspaceInvitations(id, signal);
            if (!signal?.aborted) setInvitations(inviteList);
          } else {
            setInvitations([]);
          }
        } else {
          setMembers([]);
          setInvitations([]);
        }
      } catch (err) {
        if (!signal?.aborted) {
          setError(err instanceof ApiClientError ? err.message : 'Workspace not found.');
          if (!silent) {
            setWorkspace(null);
            setMembers([]);
            setInvitations([]);
          }
        }
      } finally {
        if (!signal?.aborted && !silent) setLoading(false);
      }
    },
    [id],
  );

  useEffect(() => {
    const controller = new AbortController();
    // Re-fetch when route id or authenticated user changes so stale role controls never linger.
    if (!currentUserId) {
      setMembers([]);
      setInvitations([]);
      setActiveTab('overview');
    }
    void loadAll(controller.signal);
    return () => controller.abort();
  }, [loadAll, currentUserId]);

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    if (!workspace) return;
    setSaving(true);
    setSaveMessage(null);
    setError(null);
    try {
      const updated = await updateWorkspace(workspace.id, {
        name: name.trim(),
        description: description.trim() ? description.trim() : null,
        coverKey,
        visibility,
      });
      setWorkspace(updated);
      setSaveMessage('Changes saved to PostgreSQL.');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to save workspace.');
    } finally {
      setSaving(false);
    }
  };

  const handleArchiveToggle = async () => {
    if (!workspace) return;
    setError(null);
    try {
      const updated = await updateWorkspace(workspace.id, {
        isArchived: !workspace.isArchived,
      });
      setWorkspace(updated);
      setSaveMessage(updated.isArchived ? 'Workspace archived.' : 'Workspace restored.');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to change archive state.');
    }
  };

  const handleDelete = async () => {
    if (!workspace) return;
    setDeleting(true);
    try {
      await deleteWorkspace(workspace.id);
      navigate('/workspaces', { replace: true });
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to delete workspace.');
      setDeleting(false);
    }
  };

  const wrap = (content: React.ReactNode) =>
    isAuthenticated ? (
      <AppShellLayout>{content}</AppShellLayout>
    ) : (
      <MarketingLayout>
        <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6">{content}</div>
      </MarketingLayout>
    );

  if (loading) {
    return wrap(
      <div className="space-y-5">
        <Skeleton className="h-44 rounded-3xl" />
        <Skeleton className="h-64 rounded-3xl" />
      </div>,
    );
  }

  if (!workspace) {
    return wrap(
      <Card radius="3xl" className="mx-auto max-w-lg p-8 text-center">
        <Badge tone="pink" className="mb-3">
          Unavailable
        </Badge>
        <h1 className="text-2xl font-extrabold text-ink-primary">Workspace not found</h1>
        <p className="mt-2 text-sm text-ink-secondary">
          {error ?? 'This workspace may not exist, may be private, or may be archived.'}
        </p>
        <ButtonLink
          to={isAuthenticated ? '/workspaces' : '/explore'}
          variant="primary"
          size="sm"
          leftIcon={<ArrowLeft className="h-4 w-4" />}
          className="mt-6"
        >
          {isAuthenticated ? 'Back to My Workspaces' : 'Back to Explore'}
        </ButtonLink>
      </Card>,
    );
  }

  const isMember = workspace.myRole !== null;
  const isOwner = workspace.myRole === 'OWNER';

  return wrap(
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to={isMember ? '/workspaces' : '/explore'}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-ink-secondary hover:text-ink-primary"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>{isMember ? 'My Workspaces' : 'Explore'}</span>
        </Link>

        <div className="flex flex-wrap items-center gap-2">
          {workspace.isArchived && <Badge tone="pink">Archived (read-only)</Badge>}
          <Badge tone={workspace.visibility === 'PUBLIC' ? 'sky' : workspace.visibility === 'PRIVATE' ? 'neutral' : 'lavender'}>
            {workspace.visibility}
          </Badge>
          {workspace.myRole ? (
            <Badge tone="mint">{workspace.myRole}</Badge>
          ) : (
            <Badge tone="neutral">Read-only viewer</Badge>
          )}
        </div>
      </div>

      {/* Header card */}
      <Card radius="3xl" className="overflow-hidden p-4 sm:p-5">
        <div className="grid gap-5 md:grid-cols-[260px_1fr] md:items-center">
          <WorkspaceCover
            coverKey={workspace.coverKey}
            visibility={workspace.visibility}
            alt={`${workspace.name} cover`}
          />
          <div className="space-y-2.5">
            <h1 className="text-2xl font-extrabold tracking-[-0.025em] text-ink-primary sm:text-3xl">
              {workspace.name}
            </h1>
            <p className="text-sm leading-relaxed text-ink-secondary">
              {workspace.description ?? 'No description provided yet.'}
            </p>
            <p className="text-xs text-ink-muted">
              Owner: <span className="font-semibold text-ink-primary">{workspace.owner.name}</span> ·{' '}
              {workspace.memberCount} member{workspace.memberCount === 1 ? '' : 's'}
              {workspace.templateKey ? ` · Template: ${workspace.templateKey}` : ''}
            </p>
            <div className="flex flex-wrap gap-2 pt-2">
              {isOwner && (
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon={
                    workspace.isArchived ? (
                      <ArchiveRestore className="h-3.5 w-3.5" />
                    ) : (
                      <Archive className="h-3.5 w-3.5" />
                    )
                  }
                  onClick={handleArchiveToggle}
                >
                  {workspace.isArchived ? 'Restore workspace' : 'Archive'}
                </Button>
              )}
              {workspace.permissions.canDelete && (
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon={<Trash2 className="h-3.5 w-3.5 text-[#be123c]" />}
                  onClick={() => setDeleteOpen(true)}
                  className="text-[#be123c]"
                >
                  Delete
                </Button>
              )}
            </div>
          </div>
        </div>
      </Card>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Workspace sections">
        {(
          [
            { id: 'overview', label: 'Overview', show: true },
            { id: 'members', label: `Members (${members.length})`, show: isMember },
            { id: 'invitations', label: `Invitations (${invitations.length})`, show: isOwner },
          ] as const
        )
          .filter((t) => t.show)
          .map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                'rounded-full px-4 py-2 text-xs font-semibold transition-colors',
                activeTab === tab.id
                  ? 'bg-ink-primary text-white'
                  : 'border border-border-subtle bg-surface text-ink-secondary hover:border-border-lavender hover:text-ink-primary',
              )}
            >
              {tab.label}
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

      {saveMessage && (
        <div
          role="status"
          className="rounded-2xl border border-[#bbf7d0] bg-[#ecfdf5] px-4 py-3 text-xs font-medium text-[#047857]"
        >
          {saveMessage}
        </div>
      )}

      {/* Overview Tab */}
      {activeTab === 'overview' && (
        <div className="grid gap-5 lg:grid-cols-2">
          <Card radius="3xl" className="p-6">
            <h2 className="text-base font-bold text-ink-primary">Boards</h2>
            <ul className="mt-4 space-y-3">
              {workspace.documents.map((doc) => (
                <li
                  key={doc.id}
                  className="flex items-center justify-between gap-3 rounded-2xl border border-border-subtle bg-canvas/60 px-4 py-3.5"
                >
                  <div className="flex items-center gap-3">
                    <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-card-tint text-accent-violet">
                      <FileText className="h-4 w-4" />
                    </span>
                    <div>
                      <p className="text-sm font-semibold text-ink-primary">{doc.title}</p>
                      <p className="text-xs text-ink-muted">
                        Updated {new Date(doc.updatedAt).toLocaleString()}
                      </p>
                    </div>
                  </div>
                  <ButtonLink
                    to={`/workspaces/${workspace.id}/boards/${doc.id}`}
                    variant={workspace.permissions.canWriteCanvas ? 'primary' : 'secondary'}
                    size="sm"
                  >
                    {workspace.permissions.canWriteCanvas ? 'Open board' : 'Open read-only'}
                  </ButtonLink>
                </li>
              ))}
            </ul>
            <p className="mt-4 text-xs text-ink-muted">
              Open the board to use drawing tools, shapes, sticky notes, images, comments, version
              history, exports, and presentation mode.
            </p>
          </Card>

          {workspace.permissions.canUpdate ? (
            <Card radius="3xl" className="p-6">
              <h2 className="text-base font-bold text-ink-primary">Workspace settings</h2>
              <form onSubmit={handleSave} className="mt-4 space-y-4">
                <Input
                  label="Workspace name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
                <Textarea
                  label="Description"
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-ink-primary">Cover</label>
                  <div className="grid grid-cols-6 gap-1.5">
                    {WORKSPACE_COVER_KEYS.map((key) => (
                      <button
                        key={key}
                        type="button"
                        aria-label={`Choose cover ${key}`}
                        aria-pressed={coverKey === key}
                        onClick={() => setCoverKey(key)}
                        className={cn(
                          'h-9 overflow-hidden rounded-lg border-2',
                          coverKey === key ? 'border-accent-violet' : 'border-white',
                        )}
                      >
                        <PastelCoverArt coverKey={key} className="h-full w-full" />
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="detail-vis" className="block text-xs font-semibold text-ink-primary">
                    Visibility
                  </label>
                  <select
                    id="detail-vis"
                    value={visibility}
                    onChange={(e) => setVisibility(e.target.value as WorkspaceVisibility)}
                    className="h-11 w-full rounded-2xl border border-border-subtle bg-surface px-4 text-sm text-ink-primary shadow-pill"
                  >
                    {WORKSPACE_VISIBILITIES.map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex justify-end">
                  <Button type="submit" variant="primary" size="sm" disabled={saving}>
                    {saving ? 'Saving...' : 'Save changes'}
                  </Button>
                </div>
              </form>
            </Card>
          ) : (
            <Card radius="3xl" className="p-6">
              <h2 className="text-base font-bold text-ink-primary">Access &amp; permissions</h2>
              <p className="mt-2 text-sm leading-relaxed text-ink-secondary">
                {workspace.isArchived
                  ? 'This workspace is archived. Only the owner can restore or delete it.'
                  : workspace.myRole
                    ? `You are joined as ${workspace.myRole}. Only the workspace owner can edit metadata, invite collaborators, or delete this workspace.`
                    : 'This public workspace is visible read-only. Join via an owner invitation to edit.'}
              </p>
            </Card>
          )}
        </div>
      )}

      {/* Members Tab */}
      {activeTab === 'members' && isMember && (
        <WorkspaceMembersTab
          workspace={workspace}
          members={members}
          onChanged={() => loadAll(undefined, { silent: true })}
          onLeftWorkspace={() => navigate('/workspaces', { replace: true })}
        />
      )}

      {/* Invitations Tab */}
      {activeTab === 'invitations' && isOwner && (
        <WorkspaceInvitationsTab
          workspace={workspace}
          invitations={invitations}
          onChanged={() => loadAll(undefined, { silent: true })}
        />
      )}

      <Modal
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        badge={<Badge tone="pink">Permanent Delete</Badge>}
        title={`Delete "${workspace.name}"?`}
        description="This permanently removes the workspace, its documents, canvas objects, members, invitations, and activity logs."
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setDeleteOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={deleting}
              onClick={handleDelete}
              className="bg-[#be123c] hover:bg-[#9f1239]"
            >
              {deleting ? 'Deleting...' : 'Delete permanently'}
            </Button>
          </>
        }
      />
    </div>,
  );
}
