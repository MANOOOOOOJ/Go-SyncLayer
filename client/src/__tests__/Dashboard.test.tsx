import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { UserDTO } from '@synclayer/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import * as authService from '../services/authService';

const MOCK_USER: UserDTO = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'manoj@example.com',
  name: 'Manoj Demo',
  avatarUrl: null,
  bio: null,
  jobTitle: 'Builder',
  planTier: 'FREE',
  createdAt: new Date().toISOString(),
};

describe('Dashboard & Navigation Shell (authenticated)', () => {
  beforeEach(() => {
    vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValue(MOCK_USER);
  });

  it('renders dashboard hero, 4 sample workspace cards, collaborators, and recent activity', async () => {
    window.history.pushState({}, '', '/dashboard');
    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Create. Collaborate. Innovate.' }),
      ).toBeInTheDocument();
    });
    expect(screen.getByRole('heading', { name: 'Design Lab' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Project Alpha' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Study Group' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Creative Board' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Online Collaborators' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Recent Activity' })).toBeInTheDocument();
    expect(screen.getByText('Sample data')).toBeInTheDocument();
  });

  it('filters workspaces and shows EmptyState when no sample workspace matches', async () => {
    window.history.pushState({}, '', '/dashboard');
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('searchbox', { name: 'Search workspaces' })).toBeInTheDocument();
    });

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

  it('opens authenticated account dropdown with working Sign out, notification popover, and Create Workspace modal', async () => {
    window.history.pushState({}, '', '/dashboard');
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Open account menu' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Open account menu' }));
    expect(screen.getByText('Manoj Demo')).toBeInTheDocument();
    expect(screen.getByText('manoj@example.com')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: /Notifications/i }));
    expect(screen.getByText('Sample workspace invite')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Create Workspace' }));
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Workspace creation activates in Phase 5' }),
      ).toBeInTheDocument();
    });
  });

  it('renders all 7 shared starter templates on /templates', async () => {
    window.history.pushState({}, '', '/templates');
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Brainstorming Board' })).toBeInTheDocument();
    });
    expect(screen.getByRole('heading', { name: 'Flowchart' })).toBeInTheDocument();
    expect(screen.getByText('7 Catalog Templates · Phase 5 Creation')).toBeInTheDocument();
  });
});
