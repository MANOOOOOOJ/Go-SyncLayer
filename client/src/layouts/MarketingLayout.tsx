import { AnimatePresence, motion } from 'framer-motion';
import { Mail, Menu, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { SyncLayerLogo } from '../components/brand/SyncLayerLogo';
import { ButtonLink } from '../components/ui';

const NAV_LINKS = [
  { label: 'Features', hash: '#features' },
  { label: 'How it works', hash: '#how-it-works' },
  { label: 'Preview', hash: '#preview' },
  { label: 'Security', hash: '#security' },
  { label: 'FAQ', hash: '#faq' },
] as const;

interface MarketingLayoutProps {
  children: ReactNode;
}

export function MarketingLayout({ children }: MarketingLayoutProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  return (
    <div
      className="min-h-screen bg-canvas text-ink-primary"
      style={{ backgroundImage: 'var(--gradient-page-glow)' }}
    >
      {/* Top Navbar */}
      <header className="sticky top-0 z-40 border-b border-border-subtle/75 bg-canvas/80 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6 lg:px-8">
          <Link to="/" className="shrink-0 focus-visible:rounded-xl" aria-label="SyncLayer home">
            <SyncLayerLogo size={30} />
          </Link>

          <nav aria-label="Primary" className="hidden items-center gap-7 md:flex">
            {NAV_LINKS.map((link) => (
              <Link
                key={link.hash}
                to={`/${link.hash}`}
                className="text-sm font-medium text-ink-secondary transition-colors hover:text-ink-primary"
              >
                {link.label}
              </Link>
            ))}
          </nav>

          <div className="hidden items-center gap-2.5 md:flex">
            <ButtonLink to="/login" variant="ghost" size="sm">
              Log in
            </ButtonLink>
            <ButtonLink to="/signup" variant="primary" size="sm">
              Get Started
            </ButtonLink>
          </div>

          <button
            type="button"
            aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileMenuOpen}
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-border-subtle bg-surface text-ink-primary shadow-pill md:hidden"
          >
            {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
        </div>

        <AnimatePresence>
          {mobileMenuOpen && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.18, ease: 'easeOut' }}
              className="overflow-hidden border-t border-border-subtle/75 bg-surface/95 backdrop-blur-md md:hidden"
            >
              <nav aria-label="Mobile" className="flex flex-col gap-1 px-4 py-4">
                {NAV_LINKS.map((link) => (
                  <Link
                    key={link.hash}
                    to={`/${link.hash}`}
                    onClick={() => setMobileMenuOpen(false)}
                    className="rounded-xl px-3.5 py-2.5 text-sm font-medium text-ink-secondary transition-colors hover:bg-nav-active/70 hover:text-ink-primary"
                  >
                    {link.label}
                  </Link>
                ))}
                <div className="mt-3 flex flex-col gap-2 border-t border-border-subtle pt-3">
                  <ButtonLink
                    to="/login"
                    variant="secondary"
                    size="md"
                    onClick={() => setMobileMenuOpen(false)}
                    className="w-full"
                  >
                    Log in
                  </ButtonLink>
                  <ButtonLink
                    to="/signup"
                    variant="primary"
                    size="md"
                    onClick={() => setMobileMenuOpen(false)}
                    className="w-full"
                  >
                    Get Started
                  </ButtonLink>
                </div>
              </nav>
            </motion.div>
          )}
        </AnimatePresence>
      </header>

      <main>{children}</main>

      {/* Footer */}
      <footer className="mt-20 border-t border-border-subtle/80 bg-surface/65 backdrop-blur-sm">
        <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6 lg:px-8">
          <div className="grid gap-10 md:grid-cols-[1.5fr_repeat(3,1fr)]">
            <div className="space-y-3.5">
              <SyncLayerLogo size={28} />
              <p className="max-w-xs text-sm leading-relaxed text-ink-secondary">
                Work together. Stay in sync. A clean real-time workspace for collaborative ideas,
                planning, and visual thinking.
              </p>
              <div className="flex items-center gap-2 pt-1">
                <a
                  href="https://github.com/MANOOOOOOJ"
                  target="_blank"
                  rel="noreferrer"
                  aria-label="GitHub profile"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-border-subtle bg-surface text-ink-secondary transition-colors hover:border-border-lavender hover:text-ink-primary"
                >
                  <svg viewBox="0 0 24 24" className="h-4 w-4 fill-current" aria-hidden="true">
                    <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z" />
                  </svg>
                </a>
                <a
                  href="mailto:manojkotwal37@gmail.com"
                  aria-label="Email contact"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-border-subtle bg-surface text-ink-secondary transition-colors hover:border-border-lavender hover:text-ink-primary"
                >
                  <Mail className="h-4 w-4" />
                </a>
              </div>
            </div>

            <div>
              <h3 className="text-xs font-bold tracking-wide text-ink-primary uppercase">Product</h3>
              <ul className="mt-3.5 space-y-2.5 text-sm text-ink-secondary">
                <li>
                  <Link to="/#features" className="hover:text-ink-primary">
                    Features
                  </Link>
                </li>
                <li>
                  <Link to="/#how-it-works" className="hover:text-ink-primary">
                    How it works
                  </Link>
                </li>
                <li>
                  <Link to="/#preview" className="hover:text-ink-primary">
                    Live preview
                  </Link>
                </li>
                <li>
                  <Link to="/templates" className="hover:text-ink-primary">
                    Templates
                  </Link>
                </li>
              </ul>
            </div>

            <div>
              <h3 className="text-xs font-bold tracking-wide text-ink-primary uppercase">
                Workspace
              </h3>
              <ul className="mt-3.5 space-y-2.5 text-sm text-ink-secondary">
                <li>
                  <Link to="/explore" className="hover:text-ink-primary">
                    Explore
                  </Link>
                </li>
                <li>
                  <Link to="/dashboard" className="hover:text-ink-primary">
                    Dashboard
                  </Link>
                </li>
                <li>
                  <Link to="/signup" className="hover:text-ink-primary">
                    Create account
                  </Link>
                </li>
                <li>
                  <Link to="/login" className="hover:text-ink-primary">
                    Sign in
                  </Link>
                </li>
              </ul>
            </div>

            <div>
              <h3 className="text-xs font-bold tracking-wide text-ink-primary uppercase">Trust</h3>
              <ul className="mt-3.5 space-y-2.5 text-sm text-ink-secondary">
                <li>
                  <Link to="/#security" className="hover:text-ink-primary">
                    Security model
                  </Link>
                </li>
                <li>
                  <Link to="/#faq" className="hover:text-ink-primary">
                    FAQ
                  </Link>
                </li>
                <li>
                  <span className="text-ink-muted">Go-SyncLayer · Phase 2</span>
                </li>
              </ul>
            </div>
          </div>

          <div className="mt-10 flex flex-col items-start justify-between gap-3 border-t border-border-subtle pt-6 text-xs text-ink-muted sm:flex-row sm:items-center">
            <p>© {new Date().getFullYear()} Go-SyncLayer (SyncLayer). Built for collaborative teams.</p>
            <p>Phase 2 · Design System &amp; Marketing Preview</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
