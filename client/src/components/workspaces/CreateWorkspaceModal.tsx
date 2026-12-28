import {
  STARTER_TEMPLATES,
  WORKSPACE_COVER_KEYS,
  WORKSPACE_VISIBILITIES,
  createWorkspaceSchema,
  type WorkspaceCoverKey,
  type WorkspaceDetailDTO,
  type WorkspaceVisibility,
} from '@synclayer/shared';
import { Globe, Lock, Users } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiClientError } from '../../services/api';
import { createWorkspace } from '../../services/workspaceService';
import { cn } from '../../utils/cn';
import { PastelCoverArt } from '../illustrations/PastelCoverArt';
import { Badge, Button, Input, Modal, Textarea } from '../ui';

const VISIBILITY_META: Record<WorkspaceVisibility, { label: string; desc: string; Icon: typeof Users }> = {
  PRIVATE: { label: 'Private', desc: 'Only invited members', Icon: Lock },
  TEAM: { label: 'Team', desc: 'Shared via invitations', Icon: Users },
  PUBLIC: { label: 'Public', desc: 'Visible read-only in Explore', Icon: Globe },
};

export interface CreateWorkspaceModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (workspace: WorkspaceDetailDTO) => void;
  defaultTemplateKey?: string;
}

export function CreateWorkspaceModal({
  open,
  onClose,
  onCreated,
  defaultTemplateKey,
}: CreateWorkspaceModalProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [coverKey, setCoverKey] = useState<WorkspaceCoverKey>('design-pink');
  const [visibility, setVisibility] = useState<WorkspaceVisibility>('TEAM');
  const [templateKey, setTemplateKey] = useState<string>(defaultTemplateKey ?? '');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTemplateKey(defaultTemplateKey ?? '');
    const matched = STARTER_TEMPLATES.find((t) => t.key === defaultTemplateKey);
    setCoverKey(matched ? matched.coverKey : 'design-pink');
    setName(matched ? matched.name : '');
    setDescription('');
    setVisibility('TEAM');
    setFormError(null);
    setFieldErrors({});
  }, [open, defaultTemplateKey]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);

    const parsed = createWorkspaceSchema.safeParse({
      name,
      description: description.trim() ? description.trim() : undefined,
      coverKey,
      visibility,
      templateKey: templateKey || undefined,
    });

    if (!parsed.success) {
      const next: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] ?? 'form');
        if (!next[key]) next[key] = issue.message;
      }
      setFieldErrors(next);
      return;
    }

    setFieldErrors({});
    setSubmitting(true);
    try {
      const created = await createWorkspace(parsed.data);
      setName('');
      setDescription('');
      setTemplateKey('');
      onCreated(created);
      onClose();
    } catch (error) {
      setFormError(
        error instanceof ApiClientError ? error.message : 'Unable to create workspace.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      maxWidthClass="max-w-lg"
      badge={<Badge tone="lavender">New Workspace</Badge>}
      title="Create a workspace"
      description="Persists to PostgreSQL with you as Owner and creates a starter Main Board."
    >
      {formError && (
        <div
          role="alert"
          className="mb-4 rounded-2xl border border-[#fecdd3] bg-[#fff1f2] px-4 py-3 text-xs font-medium text-[#be123c]"
        >
          {formError}
        </div>
      )}

      <form onSubmit={handleSubmit} noValidate className="space-y-4">
        <Input
          label="Workspace name"
          placeholder="e.g. Design Lab"
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={fieldErrors.name}
        />

        <Textarea
          label="Description (optional)"
          rows={2}
          placeholder="What is this workspace for?"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          error={fieldErrors.description}
        />

        <div className="space-y-1.5">
          <label className="block text-xs font-semibold text-ink-primary">Cover style</label>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
            {WORKSPACE_COVER_KEYS.map((key) => {
              const selected = coverKey === key;
              return (
                <button
                  key={key}
                  type="button"
                  aria-label={`Select cover ${key}`}
                  aria-pressed={selected}
                  onClick={() => setCoverKey(key)}
                  className={cn(
                    'h-11 overflow-hidden rounded-xl border-2 transition-transform hover:scale-[1.03]',
                    selected ? 'border-accent-violet ring-2 ring-accent-lavender/40' : 'border-white',
                  )}
                >
                  <PastelCoverArt coverKey={key} className="h-full w-full" />
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="block text-xs font-semibold text-ink-primary">Visibility</label>
          <div className="grid grid-cols-3 gap-2">
            {WORKSPACE_VISIBILITIES.map((vis) => {
              const { label, Icon } = VISIBILITY_META[vis];
              const selected = visibility === vis;
              return (
                <button
                  key={vis}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setVisibility(vis)}
                  className={cn(
                    'flex items-center justify-center gap-1.5 rounded-2xl border px-3 py-2.5 text-xs font-semibold transition-colors',
                    selected
                      ? 'border-border-lavender bg-card-tint text-ink-primary'
                      : 'border-border-subtle bg-surface text-ink-secondary hover:border-border-lavender',
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="ws-template-select" className="block text-xs font-semibold text-ink-primary">
            Starter template (optional)
          </label>
          <select
            id="ws-template-select"
            value={templateKey}
            onChange={(e) => setTemplateKey(e.target.value)}
            className="h-11 w-full rounded-2xl border border-border-subtle bg-surface px-4 text-sm text-ink-primary shadow-pill focus:border-border-lavender focus:outline-none"
          >
            <option value="">Blank canvas</option>
            {STARTER_TEMPLATES.map((t) => (
              <option key={t.key} value={t.key}>
                {t.name} ({t.category})
              </option>
            ))}
          </select>
        </div>

        <div className="flex justify-end gap-2.5 pt-2">
          <Button variant="secondary" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" size="sm" disabled={submitting}>
            {submitting ? 'Creating...' : 'Create workspace'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
