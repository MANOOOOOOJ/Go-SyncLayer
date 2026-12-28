import { changePasswordSchema, type SessionDTO } from '@synclayer/shared';
import { Monitor, ShieldAlert } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Badge, Button, Card, Input, Skeleton } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { AppShellLayout } from '../layouts/AppShellLayout';
import { ApiClientError } from '../services/api';
import { changeAccountPassword, fetchActiveSessions } from '../services/authService';

export function SettingsPage() {
  const { clearLocalUser, logoutAll } = useAuth();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [pwErrors, setPwErrors] = useState<{ currentPassword?: string; newPassword?: string }>({});
  const [pwFormError, setPwFormError] = useState<string | null>(null);
  const [changingPw, setChangingPw] = useState(false);

  const [sessions, setSessions] = useState<SessionDTO[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [revokingAll, setRevokingAll] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetchActiveSessions(controller.signal)
      .then((list) => {
        if (!controller.signal.aborted) setSessions(list);
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setSessionsError(
            error instanceof ApiClientError ? error.message : 'Unable to load active sessions.',
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingSessions(false);
      });

    return () => controller.abort();
  }, []);

  const handlePasswordSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setPwFormError(null);

    const parsed = changePasswordSchema.safeParse({ currentPassword, newPassword });
    if (!parsed.success) {
      const next: { currentPassword?: string; newPassword?: string } = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (key === 'currentPassword' && !next.currentPassword) next.currentPassword = issue.message;
        if (key === 'newPassword' && !next.newPassword) next.newPassword = issue.message;
      }
      setPwErrors(next);
      return;
    }

    setPwErrors({});
    setChangingPw(true);
    try {
      await changeAccountPassword(parsed.data);
      clearLocalUser('/login?passwordChanged=1');
    } catch (error) {
      setPwFormError(
        error instanceof ApiClientError ? error.message : 'Unable to change password.',
      );
    } finally {
      setChangingPw(false);
    }
  };

  const handleSignOutAll = async () => {
    setRevokingAll(true);
    try {
      await logoutAll();
    } finally {
      setRevokingAll(false);
    }
  };

  return (
    <AppShellLayout>
      <div className="max-w-3xl space-y-6">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-2xl font-extrabold tracking-[-0.025em] text-ink-primary">Settings</h1>
          <Badge tone="mint" withDot>
            Security Active
          </Badge>
        </div>

        {/* Password change card */}
        <Card radius="3xl" className="p-6 sm:p-8">
          <h2 className="text-base font-bold text-ink-primary">Change password</h2>
          <p className="mt-1 flex items-center gap-1.5 text-xs text-ink-secondary">
            <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-accent-pink" />
            Changing your password revokes all active sessions, including this one, and requires
            signing in again.
          </p>

          {pwFormError && (
            <div
              role="alert"
              className="mt-4 rounded-2xl border border-[#fecdd3] bg-[#fff1f2] px-4 py-3 text-xs font-medium text-[#be123c]"
            >
              {pwFormError}
            </div>
          )}

          <form onSubmit={handlePasswordSubmit} noValidate className="mt-5 space-y-4">
            <Input
              label="Current password"
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              error={pwErrors.currentPassword}
            />
            <Input
              label="New password"
              type="password"
              autoComplete="new-password"
              hint="At least 8 characters with a letter and a number."
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              error={pwErrors.newPassword}
            />
            <div className="flex justify-end pt-1">
              <Button type="submit" variant="primary" size="md" disabled={changingPw}>
                {changingPw ? 'Updating...' : 'Update password'}
              </Button>
            </div>
          </form>
        </Card>

        {/* Active sessions card */}
        <Card radius="3xl" className="p-6 sm:p-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-ink-primary">Active sessions</h2>
              <p className="mt-0.5 text-xs text-ink-secondary">
                Tracked in PostgreSQL with rotating refresh tokens and per-request revocation.
              </p>
            </div>
            <Button
              variant="secondary"
              size="sm"
              disabled={revokingAll}
              onClick={handleSignOutAll}
            >
              {revokingAll ? 'Signing out...' : 'Sign out all devices'}
            </Button>
          </div>

          {loadingSessions ? (
            <div className="mt-5 space-y-3">
              <Skeleton className="h-16 rounded-2xl" />
              <Skeleton className="h-16 rounded-2xl" />
            </div>
          ) : sessionsError ? (
            <p className="mt-4 text-xs font-medium text-[#be123c]">{sessionsError}</p>
          ) : (
            <ul className="mt-5 space-y-3">
              {sessions.map((session) => (
                <li
                  key={session.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border-subtle bg-canvas/55 px-4 py-3.5"
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-card-tint text-accent-violet">
                      <Monitor className="h-4 w-4" />
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="truncate text-sm font-semibold text-ink-primary">
                          {session.userAgent
                            ? session.userAgent.slice(0, 60)
                            : 'Unknown browser / client'}
                        </p>
                        {session.isCurrent && <Badge tone="mint">Current session</Badge>}
                      </div>
                      <p className="mt-0.5 text-xs text-ink-muted">
                        IP: {session.ipAddress ?? '—'} · Created{' '}
                        {new Date(session.createdAt).toLocaleString()}
                      </p>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {/* Future settings preview */}
        <Card className="p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[15px] font-bold text-ink-primary">Workspace &amp; Notifications</h2>
            <Badge tone="neutral">Phases 5 &amp; 9</Badge>
          </div>
          <p className="mt-2 text-sm text-ink-secondary">
            Default board visibility, canvas grid preferences, and notification digest toggles
            connect in upcoming phases.
          </p>
        </Card>
      </div>
    </AppShellLayout>
  );
}
