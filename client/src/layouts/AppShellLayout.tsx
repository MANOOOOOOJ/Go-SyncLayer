import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowRight,
  Bell,
  Compass,
  Crown,
  Home,
  LayoutGrid,
  LayoutTemplate,
  LogOut,
  Menu,
  Search,
  Settings,
  User,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { SyncLayerLogo } from '../components/brand/SyncLayerLogo';
import { Avatar, Badge, Button, ButtonLink, Modal } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { SAMPLE_NOTIFICATIONS } from '../data/sampleDashboardData';
import { useClickOutside } from '../hooks/useClickOutside';
import { cn } from '../utils/cn';

const SIDEBAR_NAV = [
  { label: 'Home', to: '/dashboard', icon: Home },
  { label: 'My Workspaces', to: '/workspaces', icon: LayoutGrid },
  { label: 'Templates', to: '/templates', icon: LayoutTemplate },
  { label: 'Explore', to: '/explore', icon: Compass },
  { label: 'Settings', to: '/settings', icon: Settings },
  { label: 'Profile', to: '/profile', icon: User },
] as const;

export interface AppShellLayoutProps {
  children: ReactNode;
  searchQuery?: string;
  onSearchChange?: (value: string) => void;
  searchPlaceholder?: string;
}

export function AppShellLayout({
  children,
  searchQuery,
  onSearchChange,
  searchPlaceholder = 'Search workspaces... (⌘ + K)',
}: AppShellLayoutProps) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [localSearch, setLocalSearch] = useState('');

  const displayName = user?.name ?? 'User';
  const displayEmail = user?.email ?? '';

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await logout();
      setProfileOpen(false);
      navigate('/login', { replace: true });
    } finally {
      setSigningOut(false);
    }
  };

  const searchInputRef = useRef<HTMLInputElement>(null);
  const notifRef = useRef<HTMLDivElement>(null);
  const profileRef = useRef<HTMLDivElement>(null);

  const effectiveSearch = searchQuery ?? localSearch;
  const setEffectiveSearch = onSearchChange ?? setLocalSearch;
  const unreadCount = SAMPLE_NOTIFICATIONS.filter((n) => n.unread).length;

  useClickOutside(notifRef, notificationsOpen, () => setNotificationsOpen(false));
  useClickOutside(profileRef, profileOpen, () => setProfileOpen(false));

  // Keyboard shortcut: Cmd+K / Ctrl+K focuses workspace search
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  const renderSidebarContent = (onNavigate?: () => void) => (
    <div className="flex h-full flex-col justify-between px-4 py-5">
      <div>
        <div className="flex items-center justify-between px-2 pb-7">
          <Link to="/" onClick={onNavigate} aria-label="SyncLayer landing page">
            <SyncLayerLogo size={30} />
          </Link>
          {onNavigate && (
            <button
              type="button"
              onClick={onNavigate}
              aria-label="Close sidebar"
              className="inline-flex h-8 w-8 items-center justify-center rounded-full text-ink-secondary hover:bg-nav-active/70 lg:hidden"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        <nav aria-label="Workspace navigation" className="space-y-1.5">
          {SIDEBAR_NAV.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                onClick={onNavigate}
                className={({ isActive }) =>
                  cn(
                    'flex items-center gap-3 rounded-2xl px-3.5 py-2.5 text-[14px] font-medium transition-colors',
                    isActive
                      ? 'bg-nav-active font-semibold text-ink-primary shadow-[inset_0_0_0_1px_rgba(227,220,248,0.85)]'
                      : 'text-ink-secondary hover:bg-nav-active/55 hover:text-ink-primary',
                  )
                }
              >
                <Icon className="h-[18px] w-[18px] shrink-0" strokeWidth={1.85} />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </nav>
      </div>

      {/* Compact Go Pro card matching reference sidebar */}
      <div className="mt-6 rounded-2xl border border-border-lavender bg-card-tint/85 p-4 text-center shadow-pill">
        <div className="mx-auto mb-2 inline-flex h-8 w-8 items-center justify-center rounded-xl bg-amber-100/90 text-amber-500">
          <Crown className="h-4 w-4" strokeWidth={2} />
        </div>
        <h3 className="text-sm font-bold text-ink-primary">Go Pro</h3>
        <p className="mt-1 text-xs leading-snug text-ink-secondary">
          Unlock more features for your team
        </p>
        <Button
          variant="secondary"
          size="sm"
          rightIcon={<ArrowRight className="h-3.5 w-3.5" />}
          onClick={() => {
            onNavigate?.();
            setUpgradeOpen(true);
          }}
          className="mt-3.5 w-full"
        >
          Upgrade
        </Button>
      </div>
    </div>
  );

  return (
    <div
      className="relative min-h-screen bg-canvas text-ink-primary"
      style={{
        backgroundImage:
          'radial-gradient(38% 35% at 0% 100%, rgba(191, 219, 254, 0.55) 0%, transparent 72%), radial-gradient(30% 30% at 100% 0%, rgba(233, 213, 255, 0.35) 0%, transparent 70%)',
      }}
    >
      <div className="flex min-h-screen">
        {/* Desktop Sidebar */}
        <aside className="sticky top-0 hidden h-screen w-[216px] shrink-0 border-r border-border-sidebar bg-sidebar/90 backdrop-blur-sm lg:block">
          {renderSidebarContent()}
        </aside>

        {/* Mobile Drawer Sidebar */}
        <AnimatePresence>
          {mobileNavOpen && (
            <div className="fixed inset-0 z-50 lg:hidden">
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.16 }}
                onClick={() => setMobileNavOpen(false)}
                aria-hidden="true"
                className="absolute inset-0 bg-[#111837]/25 backdrop-blur-[2px]"
              />
              <motion.aside
                aria-label="Mobile workspace sidebar"
                initial={{ x: '-100%' }}
                animate={{ x: 0 }}
                exit={{ x: '-100%' }}
                transition={{ duration: 0.22, ease: 'easeOut' }}
                className="relative z-10 h-full w-[264px] border-r border-border-sidebar bg-sidebar shadow-soft"
              >
                {renderSidebarContent(() => setMobileNavOpen(false))}
              </motion.aside>
            </div>
          )}
        </AnimatePresence>

        {/* Right Workspace Shell (Top bar + page content) */}
        <div className="flex min-w-0 flex-1 flex-col">
          {/* Top Bar */}
          <header className="sticky top-0 z-30 flex h-[72px] items-center justify-between gap-3 border-b border-border-subtle/50 bg-canvas/75 px-4 backdrop-blur-md sm:px-5 lg:px-6">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <button
                type="button"
                aria-label="Open navigation sidebar"
                onClick={() => setMobileNavOpen(true)}
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-border-subtle bg-surface text-ink-primary shadow-pill lg:hidden"
              >
                <Menu className="h-4 w-4" />
              </button>

              {/* Workspace search pill */}
              <div className="relative w-full max-w-xl">
                <Search
                  className="pointer-events-none absolute top-1/2 left-4 h-4 w-4 -translate-y-1/2 text-ink-muted"
                  strokeWidth={1.9}
                />
                <input
                  ref={searchInputRef}
                  type="search"
                  value={effectiveSearch}
                  onChange={(e) => setEffectiveSearch(e.target.value)}
                  placeholder={searchPlaceholder}
                  aria-label="Search workspaces"
                  className="h-11 w-full rounded-full border border-border-subtle bg-surface pr-9 pl-11 text-sm text-ink-primary shadow-pill placeholder:text-ink-muted/90 focus:border-border-lavender focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender/50 [&::-webkit-search-cancel-button]:hidden"
                />
                {effectiveSearch && (
                  <button
                    type="button"
                    onClick={() => setEffectiveSearch('')}
                    aria-label="Clear search"
                    className="absolute top-1/2 right-3 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full text-ink-muted hover:bg-nav-active/70 hover:text-ink-primary"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2 sm:gap-3">
              {/* Sample mode pill visible on wide screens (wrapper avoids Badge inline-flex overriding hidden) */}
              <div className="hidden xl:block">
                <Badge tone="lavender">Sample UI · Phase 3</Badge>
              </div>

              {/* Notifications popover */}
              <div ref={notifRef} className="relative">
                <button
                  type="button"
                  aria-label={`Notifications (${unreadCount} unread sample)`}
                  aria-expanded={notificationsOpen}
                  onClick={() => {
                    setNotificationsOpen((prev) => !prev);
                    setProfileOpen(false);
                  }}
                  className="relative inline-flex h-10 w-10 items-center justify-center rounded-full text-ink-primary transition-colors hover:bg-nav-active/70"
                >
                  <Bell className="h-[19px] w-[19px]" strokeWidth={1.85} />
                  {unreadCount > 0 && (
                    <span
                      aria-hidden="true"
                      className="absolute top-2 right-2 h-2 w-2 rounded-full bg-accent-pink ring-2 ring-canvas"
                    />
                  )}
                </button>

                <AnimatePresence>
                  {notificationsOpen && (
                    <motion.div
                      initial={{ opacity: 0, y: 6, scale: 0.98 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: 6, scale: 0.98 }}
                      transition={{ duration: 0.15 }}
                      className="fixed top-[72px] right-4 z-40 w-[calc(100vw-2rem)] max-w-[320px] rounded-2xl border border-border-subtle bg-surface p-4 shadow-soft sm:absolute sm:top-12 sm:right-0 sm:w-[320px]"
                    >
                      <div className="flex items-center justify-between pb-3">
                        <span className="text-sm font-bold text-ink-primary">Notifications</span>
                        <Badge tone="pink">Sample data</Badge>
                      </div>
                      <ul className="space-y-2">
                        {SAMPLE_NOTIFICATIONS.map((item) => (
                          <li
                            key={item.id}
                            className="rounded-xl border border-border-subtle/80 bg-canvas/55 p-3"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <p className="text-xs font-semibold text-ink-primary">{item.title}</p>
                              {item.unread && (
                                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent-pink" />
                              )}
                            </div>
                            <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
                              {item.body}
                            </p>
                            <p className="mt-1.5 text-[11px] text-ink-muted">{item.timeAgo}</p>
                          </li>
                        ))}
                      </ul>
                      <ButtonLink
                        to="/notifications"
                        variant="soft"
                        size="sm"
                        onClick={() => setNotificationsOpen(false)}
                        className="mt-3 w-full"
                      >
                        View all notifications
                      </ButtonLink>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>

              {/* User profile dropdown */}
              <div ref={profileRef} className="relative">
                <button
                  type="button"
                  aria-label="Open account menu"
                  aria-expanded={profileOpen}
                  onClick={() => {
                    setProfileOpen((prev) => !prev);
                    setNotificationsOpen(false);
                  }}
                  className="inline-flex items-center rounded-full p-0.5 ring-2 ring-white transition-shadow hover:ring-border-lavender"
                >
                  <Avatar
                    name={displayName}
                    src={user?.avatarUrl}
                    tone="lavender"
                    size="md"
                    online
                  />
                </button>

                <AnimatePresence>
                  {profileOpen && (
                    <motion.div
                      initial={{ opacity: 0, y: 6, scale: 0.98 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: 6, scale: 0.98 }}
                      transition={{ duration: 0.15 }}
                      className="absolute top-12 right-0 z-40 w-60 rounded-2xl border border-border-subtle bg-surface p-2 shadow-soft"
                    >
                      <div className="border-b border-border-subtle px-3 py-2.5">
                        <p className="truncate text-sm font-bold text-ink-primary">{displayName}</p>
                        <p className="truncate text-xs text-ink-muted">{displayEmail}</p>
                      </div>
                      <div className="py-1.5">
                        <Link
                          to="/profile"
                          onClick={() => setProfileOpen(false)}
                          className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-ink-secondary transition-colors hover:bg-nav-active/60 hover:text-ink-primary"
                        >
                          <User className="h-4 w-4" />
                          <span>Profile</span>
                        </Link>
                        <Link
                          to="/settings"
                          onClick={() => setProfileOpen(false)}
                          className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-ink-secondary transition-colors hover:bg-nav-active/60 hover:text-ink-primary"
                        >
                          <Settings className="h-4 w-4" />
                          <span>Settings</span>
                        </Link>
                        <Link
                          to="/notifications"
                          onClick={() => setProfileOpen(false)}
                          className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-ink-secondary transition-colors hover:bg-nav-active/60 hover:text-ink-primary"
                        >
                          <Bell className="h-4 w-4" />
                          <span>Notifications</span>
                        </Link>
                        <Link
                          to="/"
                          onClick={() => setProfileOpen(false)}
                          className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-ink-secondary transition-colors hover:bg-nav-active/60 hover:text-ink-primary"
                        >
                          <Home className="h-4 w-4" />
                          <span>Back to Landing Page</span>
                        </Link>
                      </div>
                      <div className="border-t border-border-subtle pt-1.5">
                        <button
                          type="button"
                          disabled={signingOut}
                          onClick={handleSignOut}
                          className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium text-[#be123c] transition-colors hover:bg-[#fff1f2] disabled:opacity-60"
                        >
                          <LogOut className="h-4 w-4" />
                          <span>{signingOut ? 'Signing out...' : 'Sign out'}</span>
                        </button>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </div>
          </header>

          {/* Main scrollable page body */}
          <main className="flex-1 px-4 pt-4 pb-8 sm:px-5 lg:px-6">{children}</main>
        </div>
      </div>

      {/* Honest Go Pro preview modal */}
      <Modal
        open={upgradeOpen}
        onClose={() => setUpgradeOpen(false)}
        badge={<Badge tone="lavender">Plan Preview · No Billing</Badge>}
        title="SyncLayer Pro"
        description="This is a portfolio UI shell preview inspired by the reference dashboard. Paid subscriptions and billing integration are outside the MVP scope."
        footer={
          <Button variant="primary" size="sm" onClick={() => setUpgradeOpen(false)}>
            Got it
          </Button>
        }
      />
    </div>
  );
}
