import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  TEMPLATE_BLUEPRINTS,
  type TemplateDetailDTO,
  type UserDTO,
  type WorkspaceSummaryDTO,
} from '@synclayer/shared';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import * as authService from '../services/authService';
import * as templateService from '../services/templateService';
import * as workspaceService from '../services/workspaceService';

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

const NOW = new Date().toISOString();

const MOCK_WORKSPACES: WorkspaceSummaryDTO[] = [
  {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    name: 'Design Lab',
    slug: 'design-lab-aaa',
    description: 'UI systems board',
    coverKey: 'design-pink',
    coverUrl: null,
    visibility: 'TEAM',
    templateKey: 'brainstorming-board',
    ownerId: MOCK_USER.id,
    isArchived: false,
    memberCount: 3,
    myRole: 'OWNER',
    primaryDocumentId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    name: 'Project Alpha',
    slug: 'project-alpha-bbb',
    description: 'Sprint planning board',
    coverKey: 'project-blue',
    coverUrl: null,
    visibility: 'PRIVATE',
    templateKey: 'project-planning',
    ownerId: MOCK_USER.id,
    isArchived: false,
    memberCount: 1,
    myRole: 'OWNER',
    primaryDocumentId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    createdAt: NOW,
    updatedAt: NOW,
  },
];

const BRAIN_BLUEPRINTS = TEMPLATE_BLUEPRINTS['brainstorming-board'] ?? [];
const FLOW_BLUEPRINTS = TEMPLATE_BLUEPRINTS['flowchart'] ?? [];

const MOCK_TEMPLATES: TemplateDetailDTO[] = [
  {
    key: 'brainstorming-board',
    name: 'Brainstorming Board',
    category: 'Ideation',
    description: 'Cluster notes and themes rapidly.',
    coverKey: 'design-pink',
    objectCount: BRAIN_BLUEPRINTS.length,
    blueprints: BRAIN_BLUEPRINTS,
  },
  {
    key: 'flowchart',
    name: 'Flowchart',
    category: 'Engineering',
    description: 'Map system flows and decisions.',
    coverKey: 'study-lavender',
    objectCount: FLOW_BLUEPRINTS.length,
    blueprints: FLOW_BLUEPRINTS,
  },
];

describe('Dashboard & Navigation Shell (authenticated)', () => {
  beforeAll(async () => {
    await Promise.all([
      import('../pages/DashboardPage'),
      import('../pages/TemplatesPage'),
    ]);
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValue(MOCK_USER);
    vi.spyOn(workspaceService, 'fetchWorkspaces').mockImplementation(async (params) => {
      const q = params?.q?.toLowerCase() ?? '';
      const filtered = q
        ? MOCK_WORKSPACES.filter((w) => w.name.toLowerCase().includes(q))
        : MOCK_WORKSPACES;
      return {
        items: filtered,
        total: filtered.length,
        page: 1,
        limit: params?.limit ?? 4,
        totalPages: 1,
      };
    });
    vi.spyOn(templateService, 'fetchTemplates').mockResolvedValue(MOCK_TEMPLATES);
  });

  it('renders dashboard hero, persisted workspace cards, Live DB badge, and sample right panel', async () => {
    window.history.pushState({}, '', '/dashboard');
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Design Lab' })).toBeInTheDocument();
    });
    expect(
      screen.getByRole('heading', { name: 'Create. Collaborate. Innovate.' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Project Alpha' })).toBeInTheDocument();
    expect(screen.getByText('Live DB')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Online Collaborators' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Recent Activity' })).toBeInTheDocument();
  });

  it('queries backend search and shows EmptyState when no workspace matches', async () => {
    window.history.pushState({}, '', '/dashboard');
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Design Lab' })).toBeInTheDocument();
    });

    const search = screen.getByRole('searchbox', { name: 'Search workspaces' });
    fireEvent.change(search, { target: { value: 'Alpha' } });

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Project Alpha' })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Design Lab' })).not.toBeInTheDocument();
    });

    fireEvent.change(search, { target: { value: 'zzzzz-no-match' } });
    await waitFor(() => {
      expect(screen.getByText('No matching workspaces')).toBeInTheDocument();
    });

    const workspacesSection = screen.getByRole('region', { name: 'Your Workspaces' });
    fireEvent.click(within(workspacesSection).getByRole('button', { name: 'Clear search' }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Design Lab' })).toBeInTheDocument();
    });
  });

  it('opens authenticated account dropdown, notification popover, and Create Workspace modal', async () => {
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
      expect(screen.getByRole('heading', { name: 'Create a workspace' })).toBeInTheDocument();
    });
  });

  it('renders starter templates fetched from /api/templates on /templates', async () => {
    window.history.pushState({}, '', '/templates');
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Brainstorming Board' })).toBeInTheDocument();
    });
    expect(screen.getByRole('heading', { name: 'Flowchart' })).toBeInTheDocument();
    expect(screen.getByText('2 Starter Blueprints')).toBeInTheDocument();
  });
});
