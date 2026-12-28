import type { InvitationDTO, InvitationRole, WorkspaceDetailDTO } from '@synclayer/shared';
import { Check, Copy, Link2, Shield, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { ApiClientError } from '../../services/api';
import {
  createWorkspaceInvitation,
  revokeWorkspaceInvitation,
} from '../../services/invitationService';
import { Badge, Button, Card, Input } from '../ui';

interface WorkspaceInvitationsTabProps {
  workspace: WorkspaceDetailDTO;
  invitations: InvitationDTO[];
  onChanged: () => Promise<void>;
}

function getInviteStatus(inv: InvitationDTO): { label: string; tone: 'mint' | 'pink' | 'neutral' } {
  if (inv.revokedAt) return { label: 'Revoked', tone: 'pink' };
  if (new Date(inv.expiresAt).getTime() <= Date.now()) return { label: 'Expired', tone: 'neutral' };
  if (inv.maxUses !== null && inv.usesCount >= inv.maxUses) {
    return { label: 'Exhausted', tone: 'neutral' };
  }
  return { label: 'Active', tone: 'mint' };
}

export function WorkspaceInvitationsTab({
  workspace,
  invitations,
  onChanged,
}: WorkspaceInvitationsTabProps) {
  const [inviteeEmail, setInviteeEmail] = useState('');
  const [role, setRole] = useState<InvitationRole>('EDITOR');
  const [maxUses, setMaxUses] = useState('10');
  const [expiresInHours, setExpiresInHours] = useState('168');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastCreatedLink, setLastCreatedLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const canInvite = workspace.permissions.canInvite;

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setCreating(true);
    try {
      const created = await createWorkspaceInvitation(workspace.id, {
        inviteeEmail: inviteeEmail.trim() || undefined,
        role,
        maxUses: inviteeEmail.trim() ? undefined : Number(maxUses) || 10,
        expiresInHours: Number(expiresInHours) || 168,
      });
      const fullUrl = `${window.location.origin}${created.invitePath}`;
      setLastCreatedLink(fullUrl);
      setCopied(false);
      setInviteeEmail('');
      await onChanged();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create invitation.');
    } finally {
      setCreating(false);
    }
  };

  const handleCopy = async () => {
    if (!lastCreatedLink) return;
    try {
      await navigator.clipboard.writeText(lastCreatedLink);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API may be blocked in some contexts; link remains selectable in input.
    }
  };

  const handleRevoke = async (inviteId: string) => {
    setError(null);
    setRevokingId(inviteId);
    try {
      await revokeWorkspaceInvitation(workspace.id, inviteId);
      await onChanged();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to revoke invitation.');
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <div className="space-y-5">
      <Card radius="3xl" className="p-5 sm:p-6">
        <h2 className="text-base font-bold text-ink-primary">Create invitation</h2>
        <p className="mt-1 flex items-center gap-1.5 text-xs text-ink-secondary">
          <Shield className="h-3.5 w-3.5 shrink-0 text-accent-violet" />
          Invite links place tokens in the URL hash fragment (<code>#token=...</code>) so they are
          never sent in query strings or server access logs.
        </p>

        {!canInvite && (
          <p className="mt-3 rounded-2xl border border-border-lavender bg-card-tint/80 px-4 py-2.5 text-xs font-medium text-ink-secondary">
            Restore this archived workspace before issuing new invitations.
          </p>
        )}

        {error && (
          <div
            role="alert"
            className="mt-4 rounded-2xl border border-[#fecdd3] bg-[#fff1f2] px-4 py-3 text-xs font-medium text-[#be123c]"
          >
            {error}
          </div>
        )}

        {lastCreatedLink && (
          <div
            role="status"
            className="mt-4 rounded-2xl border border-[#bbf7d0] bg-[#ecfdf5] p-4"
          >
            <p className="text-xs font-bold text-[#047857]">
              Copy this link now — raw tokens are shown only once and stored HMAC-hashed.
            </p>
            <div className="mt-2.5 flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                readOnly
                value={lastCreatedLink}
                aria-label="Generated invitation link"
                className="h-9 flex-1 rounded-xl border border-[#bbf7d0] bg-white px-3 text-xs font-mono text-ink-primary"
              />
              <Button
                variant="primary"
                size="sm"
                leftIcon={copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                onClick={handleCopy}
              >
                {copied ? 'Copied' : 'Copy link'}
              </Button>
            </div>
          </div>
        )}

        <form onSubmit={handleCreate} className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Input
            label="Email (optional)"
            type="email"
            placeholder="Blank = shareable link"
            value={inviteeEmail}
            disabled={!canInvite}
            onChange={(e) => setInviteeEmail(e.target.value)}
          />
          <div className="space-y-1.5">
            <label htmlFor="inv-role" className="block text-xs font-semibold text-ink-primary">
              Role
            </label>
            <select
              id="inv-role"
              value={role}
              disabled={!canInvite}
              onChange={(e) => setRole(e.target.value as InvitationRole)}
              className="h-11 w-full rounded-2xl border border-border-subtle bg-surface px-4 text-sm text-ink-primary shadow-pill"
            >
              <option value="EDITOR">Editor</option>
              <option value="VIEWER">Viewer</option>
            </select>
          </div>
          <Input
            label="Max uses (links)"
            type="number"
            min={1}
            max={100}
            value={inviteeEmail.trim() ? '1' : maxUses}
            disabled={!canInvite || Boolean(inviteeEmail.trim())}
            onChange={(e) => setMaxUses(e.target.value)}
          />
          <Input
            label="Expires (hours)"
            type="number"
            min={1}
            max={720}
            value={expiresInHours}
            disabled={!canInvite}
            onChange={(e) => setExpiresInHours(e.target.value)}
          />
          <div className="sm:col-span-2 lg:col-span-4 flex justify-end pt-1">
            <Button
              type="submit"
              variant="primary"
              size="sm"
              leftIcon={<Link2 className="h-3.5 w-3.5" />}
              disabled={!canInvite || creating}
            >
              {creating ? 'Generating...' : 'Generate invitation'}
            </Button>
          </div>
        </form>
      </Card>

      <Card radius="3xl" className="p-5 sm:p-6">
        <h3 className="text-base font-bold text-ink-primary">
          Invitation history ({invitations.length})
        </h3>
        {invitations.length === 0 ? (
          <p className="mt-3 text-sm text-ink-muted">No invitations created yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-border-subtle">
            {invitations.map((inv) => {
              const status = getInviteStatus(inv);
              const isActive = status.label === 'Active';
              return (
                <li
                  key={inv.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-semibold text-ink-primary">
                        {inv.inviteeEmail ?? 'Shareable link'}
                      </p>
                      <Badge tone={status.tone}>{status.label}</Badge>
                      <Badge tone="neutral">{inv.role}</Badge>
                    </div>
                    <p className="mt-0.5 text-xs text-ink-muted">
                      Uses: {inv.usesCount}/{inv.maxUses ?? '∞'} · Expires{' '}
                      {new Date(inv.expiresAt).toLocaleString()}
                    </p>
                  </div>
                  {isActive && (
                    <Button
                      variant="secondary"
                      size="sm"
                      leftIcon={<Trash2 className="h-3.5 w-3.5 text-[#be123c]" />}
                      disabled={revokingId === inv.id}
                      onClick={() => handleRevoke(inv.id)}
                    >
                      Revoke
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
