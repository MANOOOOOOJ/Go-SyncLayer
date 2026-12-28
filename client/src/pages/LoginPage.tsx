import { loginSchema } from '@synclayer/shared';
import { ArrowRight, Eye, EyeOff } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { getSafeNextPath } from '../components/auth/ProtectedRoute';
import { Badge, Button, Card, Input } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { MarketingLayout } from '../layouts/MarketingLayout';
import { ApiClientError } from '../services/api';

export function LoginPage() {
  const { login, clearRedirectOverride } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const passwordChanged = searchParams.get('passwordChanged') === '1';

  useEffect(() => {
    clearRedirectOverride();
  }, [clearRedirectOverride]);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);

    const parsed = loginSchema.safeParse({ email, password });
    if (!parsed.success) {
      const nextErrors: { email?: string; password?: string } = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (key === 'email' && !nextErrors.email) nextErrors.email = issue.message;
        if (key === 'password' && !nextErrors.password) nextErrors.password = issue.message;
      }
      setFieldErrors(nextErrors);
      return;
    }

    setFieldErrors({});
    setSubmitting(true);
    try {
      await login(parsed.data);
      navigate(getSafeNextPath(searchParams.get('next'), '/dashboard'), { replace: true });
    } catch (error) {
      setFormError(
        error instanceof ApiClientError
          ? error.message
          : 'Unable to sign in right now. Please try again.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <MarketingLayout>
      <section className="mx-auto flex max-w-md items-center justify-center px-4 py-14 sm:py-20">
        <Card radius="3xl" className="w-full p-7 shadow-soft sm:p-9">
          <Badge tone="lavender" className="mb-3">
            SyncLayer Account
          </Badge>
          <h1 className="text-2xl font-extrabold tracking-[-0.03em] text-ink-primary sm:text-[28px]">
            Welcome back
          </h1>
          <p className="mt-1.5 text-sm text-ink-secondary">
            Sign in to access your SyncLayer workspace.
          </p>

          {passwordChanged && (
            <div
              role="status"
              className="mt-4 rounded-2xl border border-[#bbf7d0] bg-[#ecfdf5] px-4 py-3 text-xs font-medium text-[#047857]"
            >
              Password updated. All previous sessions were signed out—please sign in with your new
              password.
            </div>
          )}

          {formError && (
            <div
              role="alert"
              className="mt-4 rounded-2xl border border-[#fecdd3] bg-[#fff1f2] px-4 py-3 text-xs font-medium text-[#be123c]"
            >
              {formError}
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate className="mt-6 space-y-4">
            <Input
              label="Email address"
              type="email"
              name="email"
              autoComplete="email"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              error={fieldErrors.email}
            />

            <div className="relative">
              <Input
                label="Password"
                type={showPassword ? 'text' : 'password'}
                name="password"
                autoComplete="current-password"
                placeholder="Enter your password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                error={fieldErrors.password}
                className="pr-11"
              />
              <button
                type="button"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowPassword((prev) => !prev)}
                className="absolute top-[34px] right-3 inline-flex h-7 w-7 items-center justify-center rounded-full text-ink-muted hover:bg-nav-active/60 hover:text-ink-primary"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>

            <Button
              type="submit"
              variant="primary"
              size="lg"
              disabled={submitting}
              rightIcon={<ArrowRight className="h-4 w-4" />}
              className="mt-2 w-full"
            >
              {submitting ? 'Signing in...' : 'Sign in'}
            </Button>
          </form>

          <p className="mt-6 text-center text-sm text-ink-secondary">
            New to SyncLayer?{' '}
            <Link
              to={
                searchParams.get('next')
                  ? `/signup?next=${encodeURIComponent(searchParams.get('next') ?? '')}`
                  : '/signup'
              }
              className="font-semibold text-accent-violet hover:underline"
            >
              Create an account
            </Link>
          </p>
        </Card>
      </section>
    </MarketingLayout>
  );
}
