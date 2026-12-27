import { MotionConfig } from 'framer-motion';
import { useEffect } from 'react';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';
import { ComingSoonPage } from './pages/ComingSoonPage';
import { LandingPage } from './pages/LandingPage';
import { NotFoundPage } from './pages/NotFoundPage';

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
      <BrowserRouter>
        <ScrollToHash />
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route
            path="/login"
            element={
              <ComingSoonPage
                title="Sign in to SyncLayer"
                phase="Scheduled · Phase 4"
                description="Authentication, bcryptjs password hashing, rotating sessions, and PostgreSQL integration are intentionally deferred until Phase 4."
              />
            }
          />
          <Route
            path="/signup"
            element={
              <ComingSoonPage
                title="Create your account"
                phase="Scheduled · Phase 4"
                description="Account registration and persistent user profiles activate in Phase 4 once PostgreSQL is configured and migrated."
              />
            }
          />
          <Route
            path="/dashboard"
            element={
              <ComingSoonPage
                title="Main Dashboard"
                phase="Scheduled · Phase 3"
                description="The left-sidebar, top-bar, and right-panel collaborative dashboard arrives in Phase 3 right after this design system and landing page are approved."
              />
            }
          />
          <Route
            path="/explore"
            element={
              <ComingSoonPage
                title="Explore Workspaces"
                phase="Scheduled · Phase 5"
                description="Public workspace discovery, workspace CRUD, invitations, and role management are scheduled for Phase 5."
              />
            }
          />
          <Route
            path="/templates"
            element={
              <ComingSoonPage
                title="Workspace Templates"
                phase="Scheduled · Phase 5"
                description="All 7 starter templates (Brainstorming Board, Project Planning, Mind Map, Study Planner, Team Meeting, Design Thinking, Flowchart) wire up in Phase 5."
              />
            }
          />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </BrowserRouter>
    </MotionConfig>
  );
}
