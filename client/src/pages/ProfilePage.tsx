import { updateProfileSchema } from '@synclayer/shared';
import { CheckCircle2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Avatar, Badge, Button, Card, Input, Textarea } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { AppShellLayout } from '../layouts/AppShellLayout';
import { ApiClientError } from '../services/api';

export function ProfilePage() {
  const { user, updateProfile } = useAuth();

  const [name, setName] = useState(user?.name ?? '');
  const [jobTitle, setJobTitle] = useState(user?.jobTitle ?? '');
  const [bio, setBio] = useState(user?.bio ?? '');
  const [avatarUrl, setAvatarUrl] = useState(user?.avatarUrl ?? '');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!user) return;
    setName(user.name);
    setJobTitle(user.jobTitle ?? '');
    setBio(user.bio ?? '');
    setAvatarUrl(user.avatarUrl ?? '');
  }, [user]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    setSaved(false);

    const payload = {
      name: name.trim(),
      jobTitle: jobTitle.trim() ? jobTitle.trim() : null,
      bio: bio.trim() ? bio.trim() : null,
      avatarUrl: avatarUrl.trim() ? avatarUrl.trim() : null,
    };

    const parsed = updateProfileSchema.safeParse(payload);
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
    setSaving(true);
    try {
      await updateProfile(parsed.data);
      setSaved(true);
    } catch (error) {
      setFormError(
        error instanceof ApiClientError ? error.message : 'Unable to save profile changes.',
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <AppShellLayout>
      <div className="max-w-2xl space-y-6">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-2xl font-extrabold tracking-[-0.025em] text-ink-primary">
            User Profile
          </h1>
          <Badge tone="mint" withDot>
            PostgreSQL Persisted
          </Badge>
        </div>

        <Card radius="3xl" className="p-6 sm:p-8">
          <div className="flex flex-col items-start gap-4 border-b border-border-subtle pb-6 sm:flex-row sm:items-center">
            <Avatar
              name={user?.name ?? 'User'}
              src={user?.avatarUrl}
              tone="lavender"
              size="lg"
              online
            />
            <div>
              <h2 className="text-lg font-bold text-ink-primary">{user?.name}</h2>
              <p className="text-sm text-ink-secondary">{user?.email}</p>
              <p className="mt-0.5 text-xs text-ink-muted">Plan: {user?.planTier ?? 'FREE'}</p>
            </div>
          </div>

          {saved && (
            <div
              role="status"
              className="mt-5 flex items-center gap-2 rounded-2xl border border-[#bbf7d0] bg-[#ecfdf5] px-4 py-3 text-xs font-medium text-[#047857]"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              Profile updated and saved to PostgreSQL.
            </div>
          )}

          {formError && (
            <div
              role="alert"
              className="mt-5 rounded-2xl border border-[#fecdd3] bg-[#fff1f2] px-4 py-3 text-xs font-medium text-[#be123c]"
            >
              {formError}
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate className="mt-6 space-y-4">
            <Input
              label="Full name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              error={fieldErrors.name}
            />
            <Input
              label="Role / Title"
              placeholder="Product Designer, CS Student..."
              value={jobTitle}
              onChange={(e) => setJobTitle(e.target.value)}
              error={fieldErrors.jobTitle}
            />
            <Input
              label="Avatar URL (optional)"
              type="url"
              placeholder="https://example.com/avatar.png"
              hint="Must start with http:// or https://"
              value={avatarUrl}
              onChange={(e) => setAvatarUrl(e.target.value)}
              error={fieldErrors.avatarUrl}
            />
            <Textarea
              label="Bio (optional)"
              placeholder="Tell your team what you're working on..."
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              error={fieldErrors.bio}
            />

            <div className="flex justify-end pt-2">
              <Button type="submit" variant="primary" size="md" disabled={saving}>
                {saving ? 'Saving...' : 'Save changes'}
              </Button>
            </div>
          </form>
        </Card>
      </div>
    </AppShellLayout>
  );
}
