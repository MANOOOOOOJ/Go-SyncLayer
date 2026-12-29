import { MotionConfig } from 'framer-motion';
import { Suspense, lazy, useEffect } from 'react';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';
import { GuestOnlyRoute } from './components/auth/GuestOnlyRoute';
import { ProtectedRoute } from './components/auth/ProtectedRoute';
import { Skeleton } from './components/ui';
import { AuthProvider } from './context/AuthContext';
import { RealtimeProvider } from './context/RealtimeContext';
import { LandingPage } from './pages/LandingPage';
import { NotFoundPage } from './pages/NotFoundPage';

// Lazy-load app, auth, and Konva whiteboard routes so the initial landing entry chunk stays compact.
const DashboardPage = lazy(() =>
  import('./pages/DashboardPage').then((m) => ({ default: m.DashboardPage })),
);
const ExplorePage = lazy(() =>
  import('./pages/ExplorePage').then((m) => ({ default: m.ExplorePage })),
);
const InviteAcceptPage = lazy(() =>
  import('./pages/InviteAcceptPage').then((m) => ({ default: m.InviteAcceptPage })),
);
const LoginPage = lazy(() =>
  import('./pages/LoginPage').then((m) => ({ default: m.LoginPage })),
);
const NotificationsPage = lazy(() =>
  import('./pages/NotificationsPage').then((m) => ({ default: m.NotificationsPage })),
);
const ProfilePage = lazy(() =>
  import('./pages/ProfilePage').then((m) => ({ default: m.ProfilePage })),
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })),
);
const SignupPage = lazy(() =>
  import('./pages/SignupPage').then((m) => ({ default: m.SignupPage })),
);
const TemplatesPage = lazy(() =>
  import('./pages/TemplatesPage').then((m) => ({ default: m.TemplatesPage })),
);
const WorkspaceDetailPage = lazy(() =>
  import('./pages/WorkspaceDetailPage').then((m) => ({ default: m.WorkspaceDetailPage })),
);
const WorkspacesPage = lazy(() =>
  import('./pages/WorkspacesPage').then((m) => ({ default: m.WorkspacesPage })),
);
const WhiteboardPage = lazy(() => import('./pages/WhiteboardPage'));

function PageRouteFallback() {
  return (
    <div className="min-h-screen bg-canvas p-6" aria-label="Loading page">
      <div className="mx-auto max-w-6xl space-y-4">
        <Skeleton className="h-12 w-full rounded-2xl" />
        <Skeleton className="h-40 w-full rounded-3xl" />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Skeleton className="h-44 rounded-3xl" />
          <Skeleton className="h-44 rounded-3xl" />
          <Skeleton className="h-44 rounded-3xl" />
          <Skeleton className="h-44 rounded-3xl" />
        </div>
      </div>
    </div>
  );
}

function WhiteboardRouteFallback() {
  return (
    <div className="flex h-[100dvh] flex-col bg-[#fcfbfe] p-4" aria-label="Loading whiteboard">
      <Skeleton className="h-12 w-full rounded-2xl" />
      <Skeleton className="mt-4 flex-1 rounded-3xl" />
    </div>
  );
}

function ScrollToHash() {
  const { pathname, hash } = useLocation();

  useEffect(() => {
    if (hash) {
      const target = document.getElementById(hash.slice(1));
      if (target && typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ behavior: 'auto' });
        return;
      }
    }
    if (typeof window.scrollTo === 'function') {
      window.scrollTo(0, 0);
    }
  }, [pathname, hash]);

  return null;
}

export function App() {
  return (
    <MotionConfig reducedMotion="user">
      <AuthProvider>
        <RealtimeProvider>
          <BrowserRouter>
          <ScrollToHash />
          <Suspense fallback={<PageRouteFallback />}>
            <Routes>
              <Route path="/" element={<LandingPage />} />
              <Route
                path="/login"
                element={
                  <GuestOnlyRoute>
                    <LoginPage />
                  </GuestOnlyRoute>
                }
              />
              <Route
                path="/signup"
                element={
                  <GuestOnlyRoute>
                    <SignupPage />
                  </GuestOnlyRoute>
                }
              />

              {/* Public read-only discovery & hash-fragment invitation acceptance */}
              <Route path="/explore" element={<ExplorePage />} />
              <Route path="/invite" element={<InviteAcceptPage />} />
              {/* Server enforces PUBLIC/member/archived access on /workspaces/:id and its boards */}
              <Route path="/workspaces/:id" element={<WorkspaceDetailPage />} />
              <Route
                path="/workspaces/:id/boards/:documentId"
                element={
                  <Suspense fallback={<WhiteboardRouteFallback />}>
                    <WhiteboardPage />
                  </Suspense>
                }
              />

              {/* Protected Application Routes */}
              <Route
                path="/dashboard"
                element={
                  <ProtectedRoute>
                    <DashboardPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/workspaces"
                element={
                  <ProtectedRoute>
                    <WorkspacesPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/templates"
                element={
                  <ProtectedRoute>
                    <TemplatesPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/profile"
                element={
                  <ProtectedRoute>
                    <ProfilePage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/settings"
                element={
                  <ProtectedRoute>
                    <SettingsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/notifications"
                element={
                  <ProtectedRoute>
                    <NotificationsPage />
                  </ProtectedRoute>
                }
              />

              <Route path="*" element={<NotFoundPage />} />
            </Routes>
          </Suspense>
          </BrowserRouter>
        </RealtimeProvider>
      </AuthProvider>
    </MotionConfig>
  );
}
