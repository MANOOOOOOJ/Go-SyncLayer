import type { InvitationPreviewDTO } from '@synclayer/shared';
import { ArrowRight, CheckCircle2, Mail } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Badge, Button, ButtonLink, Card, Skeleton, WorkspaceCover } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { AppShellLayout } from '../layouts/AppShellLayout';
import { MarketingLayout } from '../layouts/MarketingLayout';
import { ApiClientError } from '../services/api';
import { acceptInvitation, previewInvitation } from '../services/invitationService';

const PENDING_INVITE_STORAGE_KEY = 'sl_pending_invite_token';

function readTokenFromHashOrSession(): string | null {
  const hash = window.location.hash;
  if (hash.startsWith('#')) {
    const params = new URLSearchParams(hash.slice(1));
    const token = params.get('token');
    if (token) {
      try {
        sessionStorage.setItem(PENDING_INVITE_STORAGE_KEY, token);
      } catch {
        // Ignore storage restrictions; token stays in memory.
      }
      // Remove fragment from visible URL bar immediately after reading.
      window.history.replaceState(null, '', window.location.pathname);
      return token;
    }
  }
  try {
    return sessionStorage.getItem(PENDING_INVITE_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function InviteAcceptPage() {
  const { isAuthenticated, user } = useAuth();
  const navigate = useNavigate();

  const [token, setToken] = useState<string | null>(null);
  const [preview, setPreview] = useState<InvitationPreviewDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [accepting, setAccepting] = useState(false);

  useEffect(() => {
    const resolved = readTokenFromHashOrSession();
    setToken(resolved);
    if (!resolved) {
      setLoading(false);
      setError('No invitation token was found. Open the full invitation link shared with you.');
      return;
    }

    let cancelled = false;
    previewInvitation(resolved)
      .then((data) => {
        if (!cancelled) setPreview(data);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof ApiClientError ? err.message : 'Unable to load invitation.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const handleAccept = async () => {
    if (!token) return;
    setError(null);
    setAccepting(true);
    try {
      const result = await acceptInvitation(token);
      try {
        sessionStorage.removeItem(PENDING_INVITE_STORAGE_KEY);
      } catch {
        // Ignore storage restrictions.
      }
      navigate(`/workspaces/${result.workspaceId}`, { replace: true });
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to accept invitation.');
    } finally {
      setAccepting(false);
    }
  };

  const wrap = (node: React.ReactNode) =>
    isAuthenticated ? (
      <AppShellLayout>{node}</AppShellLayout>
    ) : (
      <MarketingLayout>{node}</MarketingLayout>
    );

  return wrap(
    <section className="mx-auto flex max-w-lg items-center justify-center px-4 py-14 sm:py-20">
      <Card radius="3xl" className="w-full p-7 shadow-soft sm:p-9">
        {loading ? (
          <div className="space-y-4">
            <Skeleton className="h-32 rounded-2xl" />
            <Skeleton className="h-8 w-2/3" />
            <Skeleton className="h-10 w-full rounded-full" />
          </div>
        ) : !preview ? (
          <div className="text-center">
            <Badge tone="pink" className="mb-3">
              Invitation Unavailable
            </Badge>
            <h1 className="text-2xl font-extrabold text-ink-primary">Unable to open invitation</h1>
            <p className="mt-2 text-sm text-ink-secondary">{error}</p>
            <ButtonLink to={isAuthenticated ? '/dashboard' : '/'} variant="primary" size="sm" className="mt-6">
              Go Home
            </ButtonLink>
          </div>
        ) : (
          <div className="space-y-5">
            <WorkspaceCover
              coverKey={preview.coverKey}
              visibility={preview.visibility}
              alt={`${preview.workspaceName} cover`}
            />

            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={preview.status === 'VALID' ? 'mint' : 'pink'}>{preview.status}</Badge>
              <Badge tone="lavender">Role: {preview.role}</Badge>
            </div>

            <div>
              <h1 className="text-2xl font-extrabold tracking-[-0.025em] text-ink-primary">
                Join {preview.workspaceName}
              </h1>
              {preview.workspaceDescription && (
                <p className="mt-1.5 text-sm leading-relaxed text-ink-secondary">
                  {preview.workspaceDescription}
                </p>
              )}
              {preview.requiresEmailMatch && preview.maskedEmail && (
                <p className="mt-2.5 flex items-center gap-1.5 text-xs text-ink-secondary">
                  <Mail className="h-3.5 w-3.5 text-accent-violet" />
                  Restricted to <strong>{preview.maskedEmail}</strong>
                </p>
              )}
              <p className="mt-1 text-xs text-ink-muted">
                Expires {new Date(preview.expiresAt).toLocaleString()}
              </p>
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-2xl border border-[#fecdd3] bg-[#fff1f2] px-4 py-3 text-xs font-medium text-[#be123c]"
              >
                {error}
              </div>
            )}

            {preview.status !== 'VALID' ? (
              <ButtonLink to={isAuthenticated ? '/workspaces' : '/'} variant="secondary" size="md" className="w-full">
                Back to SyncLayer
              </ButtonLink>
            ) : isAuthenticated ? (
              <div className="space-y-2.5">
                <p className="text-xs text-ink-muted">
                  Signed in as <strong>{user?.email}</strong>
                </p>
                <Button
                  variant="primary"
                  size="lg"
                  disabled={accepting}
                  leftIcon={<CheckCircle2 className="h-4 w-4" />}
                  onClick={handleAccept}
                  className="w-full"
                >
                  {accepting ? 'Joining...' : 'Accept invitation'}
                </Button>
              </div>
            ) : (
              <div className="space-y-2.5">
                <ButtonLink
                  to="/login?next=%2Finvite"
                  variant="primary"
                  size="lg"
                  rightIcon={<ArrowRight className="h-4 w-4" />}
                  className="w-full"
                >
                  Sign in to accept
                </ButtonLink>
                <ButtonLink
                  to="/signup?next=%2Finvite"
                  variant="secondary"
                  size="md"
                  className="w-full"
                >
                  Create an account
                </ButtonLink>
              </div>
            )}
          </div>
        )}
      </Card>
    </section>,
  );
}
