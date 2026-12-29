import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import * as authService from '../services/authService';

describe('Landing Page & Public Routing', () => {
  beforeAll(async () => {
    await import('../pages/SignupPage');
  });

  beforeEach(() => {
    vi.spyOn(authService, 'fetchCurrentUser').mockRejectedValue(new Error('Unauthenticated'));
  });

  it('renders the hero headline, subtitle, CTAs, and key marketing sections', async () => {
    window.history.pushState({}, '', '/');
    render(<App />);

    expect(
      screen.getByRole('heading', { name: 'Create. Collaborate. Innovate.' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("One shared space for your team's ideas, projects and creativity."),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /Get Started/i }).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole('link', { name: /Explore Workspace/i })).toBeInTheDocument();

    expect(screen.getByRole('heading', { name: 'Design Lab' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Project Alpha' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Study Group' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Creative Board' })).toBeInTheDocument();

    await waitFor(() => {
      expect(authService.fetchCurrentUser).toHaveBeenCalledTimes(1);
    });
  });

  it('switches tabs in the interactive UI preview section', () => {
    window.history.pushState({}, '', '/');
    render(<App />);

    const flowchartTab = screen.getByRole('tab', { name: 'Flowchart' });
    fireEvent.click(flowchartTab);
    expect(flowchartTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Sync Architecture Flow')).toBeInTheDocument();
  });

  it('renders the real Signup page and 404 route', async () => {
    window.history.pushState({}, '', '/signup');
    const { unmount } = render(<App />);
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Create your account' })).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'Create account' })).toBeInTheDocument();
    unmount();

    window.history.pushState({}, '', '/does-not-exist');
    render(<App />);
    expect(screen.getByText('404 · Not Found')).toBeInTheDocument();
  });
});
