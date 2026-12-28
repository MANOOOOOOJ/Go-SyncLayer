import type { WorkspaceDetailDTO, WorkspaceMemberDTO } from '@synclayer/shared';
import { Crown, LogOut, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { ApiClientError } from '../../services/api';
import {
  leaveWorkspace,
  removeWorkspaceMember,
  transferWorkspaceOwnership,
  updateWorkspaceMemberRole,
} from '../../services/workspaceService';
import { Avatar, Badge, Button, Card, Modal } from '../ui';

interface WorkspaceMembersTabProps {
  workspace: WorkspaceDetailDTO;
  members: WorkspaceMemberDTO[];
  onChanged: () => Promise<void>;
  onLeftWorkspace: () => void;
}

export function WorkspaceMembersTab({
  workspace,
  members,
  onChanged,
  onLeftWorkspace,
}: WorkspaceMembersTabProps) {
  const { user } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [transferTarget, setTransferTarget] = useState<WorkspaceMemberDTO | null>(null);
  const [leaving, setLeaving] = useState(false);

  const canManage = workspace.permissions.canManageMembers;
  const canTransfer = workspace.permissions.canTransferOwnership;
  const canLeave = workspace.permissions.canLeave;

  const handleRoleChange = async (member: WorkspaceMemberDTO, nextRole: 'EDITOR' | 'VIEWER') => {
    setError(null);
    setBusyId(member.userId);
    try {
      await updateWorkspaceMemberRole(workspace.id, member.userId, nextRole);
      await onChanged();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to update role.');
    } finally {
      setBusyId(null);
    }
  };

  const handleRemove = async (member: WorkspaceMemberDTO) => {
    setError(null);
    setBusyId(member.userId);
    try {
      await removeWorkspaceMember(workspace.id, member.userId);
      await onChanged();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to remove member.');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmTransfer = async () => {
    if (!transferTarget) return;
    setError(null);
    setBusyId(transferTarget.userId);
    try {
      await transferWorkspaceOwnership(workspace.id, transferTarget.userId);
      setTransferTarget(null);
      await onChanged();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to transfer ownership.');
    } finally {
      setBusyId(null);
    }
  };

  const handleLeave = async () => {
    setError(null);
    setLeaving(true);
    try {
      await leaveWorkspace(workspace.id);
      onLeftWorkspace();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to leave workspace.');
      setLeaving(false);
    }
  };

  return (
    <Card radius="3xl" className="p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4">
        <div>
          <h2 className="text-base font-bold text-ink-primary">Members ({members.length})</h2>
          <p className="text-xs text-ink-muted">
            Emails are hidden from member lists for privacy. Every workspace has exactly one Owner.
          </p>
        </div>

        {canLeave && (
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<LogOut className="h-3.5 w-3.5" />}
            disabled={leaving}
            onClick={handleLeave}
          >
            {leaving ? 'Leaving...' : 'Leave workspace'}
          </Button>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="mb-4 rounded-2xl border border-[#fecdd3] bg-[#fff1f2] px-4 py-3 text-xs font-medium text-[#be123c]"
        >
          {error}
        </div>
      )}

      <ul className="divide-y divide-border-subtle">
        {members.map((member) => {
          const isOwner = member.role === 'OWNER';
          const isSelf = member.userId === user?.id;
          return (
            <li
              key={member.id}
              className="flex flex-wrap items-center justify-between gap-3 py-3.5"
            >
              <div className="flex min-w-0 items-center gap-3">
                <Avatar
                  name={member.user.name}
                  src={member.user.avatarUrl}
                  tone={isOwner ? 'lavender' : member.role === 'EDITOR' ? 'sky' : 'mint'}
                  size="md"
                />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate text-sm font-semibold text-ink-primary">
                      {member.user.name} {isSelf && <span className="text-xs text-ink-muted">(You)</span>}
                    </p>
                    <Badge tone={isOwner ? 'lavender' : member.role === 'EDITOR' ? 'sky' : 'neutral'}>
                      {member.role}
                    </Badge>
                  </div>
                  <p className="text-xs text-ink-muted">
                    {member.user.jobTitle ?? 'Collaborator'} · Joined{' '}
                    {new Date(member.joinedAt).toLocaleDateString()}
                  </p>
                </div>
              </div>

              {!isOwner && canManage && (
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label={`Role for ${member.user.name}`}
                    value={member.role}
                    disabled={busyId === member.userId}
                    onChange={(e) =>
                      handleRoleChange(member, e.target.value as 'EDITOR' | 'VIEWER')
                    }
                    className="h-9 rounded-full border border-border-subtle bg-surface px-3 text-xs font-semibold text-ink-primary"
                  >
                    <option value="EDITOR">Editor</option>
                    <option value="VIEWER">Viewer</option>
                  </select>

                  {canTransfer && (
                    <Button
                      variant="soft"
                      size="sm"
                      leftIcon={<Crown className="h-3.5 w-3.5 text-amber-500" />}
                      disabled={busyId === member.userId}
                      onClick={() => setTransferTarget(member)}
                    >
                      Make owner
                    </Button>
                  )}

                  <button
                    type="button"
                    aria-label={`Remove ${member.user.name}`}
                    disabled={busyId === member.userId}
                    onClick={() => handleRemove(member)}
                    className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-border-subtle text-ink-muted transition-colors hover:border-[#fecdd3] hover:bg-[#fff1f2] hover:text-[#be123c]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      <Modal
        open={transferTarget !== null}
        onClose={() => setTransferTarget(null)}
        badge={<Badge tone="pink">Ownership Transfer</Badge>}
        title={`Transfer ownership to ${transferTarget?.user.name ?? ''}?`}
        description="This atomically promotes them to Owner and demotes your role to Editor. You will lose Owner-only management permissions immediately."
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setTransferTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={busyId !== null}
              onClick={handleConfirmTransfer}
            >
              Confirm transfer
            </Button>
          </>
        }
      />
    </Card>
  );
}
