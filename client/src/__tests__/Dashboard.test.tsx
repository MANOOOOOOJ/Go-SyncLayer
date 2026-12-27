import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../App';

describe('Phase 3 Dashboard & Navigation Shell', () => {
  it('renders dashboard hero, 4 sample workspace cards, collaborators, and recent activity', () => {
    window.history.pushState({}, '', '/dashboard');
    render(<App />);

    expect(
      screen.getByRole('heading', { name: 'Create. Collaborate. Innovate.' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Design Lab' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Project Alpha' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Study Group' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Creative Board' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Online Collaborators' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Recent Activity' })).toBeInTheDocument();
    expect(screen.getByText('Sample data')).toBeInTheDocument();
  });

  it('filters workspaces and shows EmptyState when no sample workspace matches', () => {
    window.history.pushState({}, '', '/dashboard');
    render(<App />);

    const search = screen.getByRole('searchbox', { name: 'Search workspaces' });
    fireEvent.change(search, { target: { value: 'Alpha' } });
    expect(screen.getByRole('heading', { name: 'Project Alpha' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Design Lab' })).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'zzzzz-no-match' } });
    expect(screen.getByText('No matching sample workspaces')).toBeInTheDocument();

    const workspacesSection = screen.getByRole('region', { name: 'Your Workspaces' });
    fireEvent.click(within(workspacesSection).getByRole('button', { name: 'Clear search' }));
    expect(screen.getByRole('heading', { name: 'Design Lab' })).toBeInTheDocument();
  });

  it('opens user profile dropdown, notification popover, and honest Create Workspace modal', async () => {
    window.history.pushState({}, '', '/dashboard');
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'Open account menu' }));
    expect(screen.getByText('You (Demo Preview)')).toBeInTheDocument();
    expect(screen.getByText('Sign out (Phase 4)')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Notifications/i }));
    expect(screen.getByText('Sample workspace invite')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Create Workspace' }));
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Workspace creation activates in Phase 5' }),
      ).toBeInTheDocument();
    });
  });

  it('renders all 7 shared starter templates on /templates', () => {
    window.history.pushState({}, '', '/templates');
    render(<App />);

    expect(screen.getByRole('heading', { name: 'Brainstorming Board' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Flowchart' })).toBeInTheDocument();
    expect(screen.getByText('7 Catalog Templates · Phase 5 Creation')).toBeInTheDocument();
  });
});
