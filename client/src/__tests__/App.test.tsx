import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../App';

describe('Phase 2 Landing Page & Routing', () => {
  it('renders the hero headline, subtitle, CTAs, and key marketing sections', () => {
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
  });

  it('switches tabs in the interactive UI preview section', () => {
    window.history.pushState({}, '', '/');
    render(<App />);

    const flowchartTab = screen.getByRole('tab', { name: 'Flowchart' });
    fireEvent.click(flowchartTab);
    expect(flowchartTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Sync Architecture Flow')).toBeInTheDocument();
  });

  it('navigates cleanly to honest phase placeholder routes and 404', () => {
    window.history.pushState({}, '', '/signup');
    const { unmount } = render(<App />);
    expect(screen.getByRole('heading', { name: 'Create your account' })).toBeInTheDocument();
    expect(screen.getByText('Scheduled · Phase 4')).toBeInTheDocument();
    unmount();

    window.history.pushState({}, '', '/does-not-exist');
    render(<App />);
    expect(screen.getByText('404 · Not Found')).toBeInTheDocument();
  });
});
