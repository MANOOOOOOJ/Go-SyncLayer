import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  STARTER_TEMPLATES,
  TEMPLATE_BLUEPRINTS,
  type InvitationDTO,
  type InvitationPreviewDTO,
  type TemplateDetailDTO,
  type UserDTO,
  type WorkspaceDetailDTO,
  type WorkspaceMemberDTO,
  type WorkspaceSummaryDTO,
} from '@synclayer/shared';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { WorkspaceCard } from '../components/dashboard/WorkspaceCard';
import { MemoryRouter } from 'react-router-dom';
import * as authService from '../services/authService';
import * as invitationService from '../services/invitationService';
import * as templateService from '../services/templateService';
import * as workspaceService from '../services/workspaceService';

const OWNER_USER: UserDTO = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'owner@synclayer.local',
  name: 'Owner User',
  avatarUrl: null,
  bio: null,
  jobTitle: 'Architect',
  planTier: 'FREE',
  createdAt: new Date().toISOString(),
};

const EDITOR_USER: UserDTO = {
  id: '22222222-2222-4222-8222-222222222222',
  email: 'editor@synclayer.local',
  name: 'Editor User',
  avatarUrl: null,
  bio: null,
  jobTitle: 'Designer',
  planTier: 'FREE',
  createdAt: new Date().toISOString(),
};

const NOW = new Date().toISOString();
const WS_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function makeWorkspaceDetail(
  overrides: Partial<WorkspaceDetailDTO> = {},
): WorkspaceDetailDTO {
  const role = overrides.myRole === undefined ? 'OWNER' : overrides.myRole;
  const isOwner = role === 'OWNER';
  const isArchived = overrides.isArchived ?? false;
  return {
    id: WS_ID,
    name: 'Sync Lab',
    slug: 'sync-lab-abc',
    description: 'Realtime brainstorming space',
    coverKey: 'design-pink',
    coverUrl: null,
    visibility: 'TEAM',
    templateKey: 'brainstorming-board',
    ownerId: OWNER_USER.id,
    isArchived,
    memberCount: 2,
    myRole: role,
    primaryDocumentId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    createdAt: NOW,
    updatedAt: NOW,
    owner: {
      id: OWNER_USER.id,
      name: OWNER_USER.name,
      avatarUrl: null,
      jobTitle: OWNER_USER.jobTitle,
    },
    documents: [
      {
        id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        title: 'Main Board',
        updatedAt: NOW,
      },
    ],
    permissions: {
      canUpdate: isOwner && !isArchived,
      canDelete: isOwner,
      canInvite: isOwner && !isArchived,
      canManageMembers: isOwner && !isArchived,
      canLeave: role === 'EDITOR' || role === 'VIEWER',
      canTransferOwnership: isOwner && !isArchived,
      canWriteCanvas: (isOwner || role === 'EDITOR') && !isArchived,
    },
    ...overrides,
  };
}

const MEMBERS: WorkspaceMemberDTO[] = [
  {
    id: 'm1',
    workspaceId: WS_ID,
    userId: OWNER_USER.id,
    role: 'OWNER',
    joinedAt: NOW,
    lastSeenAt: null,
    user: {
      id: OWNER_USER.id,
      name: OWNER_USER.name,
      avatarUrl: null,
      jobTitle: 'Architect',
    },
  },
  {
    id: 'm2',
    workspaceId: WS_ID,
    userId: EDITOR_USER.id,
    role: 'EDITOR',
    joinedAt: NOW,
    lastSeenAt: null,
    user: {
      id: EDITOR_USER.id,
      name: EDITOR_USER.name,
      avatarUrl: null,
      jobTitle: 'Designer',
    },
  },
];

const INVITATIONS: InvitationDTO[] = [
  {
    id: 'inv-1',
    workspaceId: WS_ID,
    inviteeEmail: null,
    role: 'EDITOR',
    maxUses: 5,
    usesCount: 1,
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    revokedAt: null,
    acceptedAt: null,
    createdAt: NOW,
  },
];

const ALL_TEMPLATES: TemplateDetailDTO[] = STARTER_TEMPLATES.map((meta) => {
  const blueprints = TEMPLATE_BLUEPRINTS[meta.key] ?? [];
  return {
    ...meta,
    objectCount: blueprints.length,
    blueprints,
  };
});

describe('Phase 5 Workspaces, Templates, Invitations & Explore', () => {
  beforeAll(async () => {
    await Promise.all([
      import('../pages/DashboardPage'),
      import('../pages/WorkspaceDetailPage'),
      import('../pages/TemplatesPage'),
      import('../pages/InviteAcceptPage'),
      import('../pages/ExplorePage'),
      import('../pages/LoginPage'),
    ]);
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
  });

  it('WorkspaceCard shows Archive and Delete menu items only for OWNER', () => {
    const ownerCard: WorkspaceSummaryDTO = {
      ...makeWorkspaceDetail({ myRole: 'OWNER' }),
    };
    const editorCard: WorkspaceSummaryDTO = {
      ...makeWorkspaceDetail({ myRole: 'EDITOR' }),
    };

    const { rerender } = render(
      <MemoryRouter>
        <WorkspaceCard
          workspace={ownerCard}
          onArchiveToggle={vi.fn()}
          onDelete={vi.fn()}
        />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'More options for Sync Lab' }));
    expect(screen.getByRole('menuitem', { name: 'Archive' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();

    rerender(
      <MemoryRouter>
        <WorkspaceCard
          workspace={editorCard}
          onArchiveToggle={vi.fn()}
          onDelete={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('menuitem', { name: 'Archive' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).not.toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Open workspace' })).toBeInTheDocument();
  });

  it('CreateWorkspaceModal validates input and submits to workspaceService.createWorkspace', async () => {
    vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValue(OWNER_USER);
    vi.spyOn(workspaceService, 'fetchWorkspaces').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      limit: 4,
      totalPages: 1,
    });
    const createdWs = makeWorkspaceDetail({ name: 'New Idea Board' });
    const createSpy = vi
      .spyOn(workspaceService, 'createWorkspace')
      .mockResolvedValue(createdWs);
    vi.spyOn(workspaceService, 'fetchWorkspaceDetail').mockResolvedValue(createdWs);
    vi.spyOn(workspaceService, 'fetchWorkspaceMembers').mockResolvedValue(MEMBERS);
    vi.spyOn(invitationService, 'fetchWorkspaceInvitations').mockResolvedValue([]);

    window.history.pushState({}, '', '/dashboard');
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Create Workspace' })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Workspace' }));

    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create workspace' }));
    expect(createSpy).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText('Workspace name'), {
      target: { value: 'New Idea Board' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create workspace' }));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'New Idea Board',
          coverKey: 'design-pink',
          visibility: 'TEAM',
        }),
      );
    });
  });

  it('WorkspaceDetailPage renders Owner tabs vs hiding owner controls for EDITOR', async () => {
    vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValue(OWNER_USER);
    vi.spyOn(workspaceService, 'fetchWorkspaceDetail').mockResolvedValue(makeWorkspaceDetail());
    vi.spyOn(workspaceService, 'fetchWorkspaceMembers').mockResolvedValue(MEMBERS);
    vi.spyOn(invitationService, 'fetchWorkspaceInvitations').mockResolvedValue(INVITATIONS);

    window.history.pushState({}, '', `/workspaces/${WS_ID}`);
    const { unmount } = render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Sync Lab' })).toBeInTheDocument();
    });
    expect(screen.getByRole('tab', { name: 'Overview' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Members (2)' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Invitations (1)' })).toBeInTheDocument();
    const openBoardLink = screen.getByRole('link', { name: 'Open board' });
    expect(openBoardLink).toHaveAttribute(
      'href',
      `/workspaces/${WS_ID}/boards/dddddddd-dddd-4ddd-8ddd-dddddddddddd`,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Invitations (1)' }));
    expect(await screen.findByRole('heading', { name: 'Create invitation' })).toBeInTheDocument();

    // Regression test: creating an invite must keep the once-only /invite#token=... link rendered after refresh
    const createInviteSpy = vi
      .spyOn(invitationService, 'createWorkspaceInvitation')
      .mockResolvedValue({
        invitation: {
          ...INVITATIONS[0]!,
          id: 'inv-2',
        },
        rawToken: 'tok_once_only_test_999',
        invitePath: '/invite#token=tok_once_only_test_999',
      });
    fireEvent.click(screen.getByRole('button', { name: 'Generate invitation' }));
    await waitFor(() => {
      expect(createInviteSpy).toHaveBeenCalledTimes(1);
    });
    const linkInput = await screen.findByLabelText('Generated invitation link');
    expect((linkInput as HTMLInputElement).value).toContain('/invite#token=tok_once_only_test_999');
    expect((linkInput as HTMLInputElement).value).not.toContain('?token=');
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeInTheDocument();

    // Regression test: signing out from non-ProtectedRoute /workspaces/:id redirects to /login
    vi.spyOn(authService, 'logoutAccount').mockResolvedValue(undefined);
    fireEvent.click(screen.getByRole('button', { name: 'Open account menu' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => {
      expect(window.location.pathname).toBe('/login');
    });
    unmount();

    vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValue(EDITOR_USER);
    vi.spyOn(workspaceService, 'fetchWorkspaceDetail').mockResolvedValue(
      makeWorkspaceDetail({ myRole: 'EDITOR' }),
    );
    window.history.pushState({}, '', `/workspaces/${WS_ID}`);
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Sync Lab' })).toBeInTheDocument();
    });
    expect(screen.queryByRole('tab', { name: /Invitations/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    expect(screen.getByText('Access & permissions')).toBeInTheDocument();
  });

  it('TemplatesPage filters by category and opens SVG preview modal', async () => {
    vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValue(OWNER_USER);
    vi.spyOn(templateService, 'fetchTemplates').mockResolvedValue(ALL_TEMPLATES);

    window.history.pushState({}, '', '/templates');
    render(<App />);

    // Wait for fetchTemplates() to resolve (badge displays "7 Starter Blueprints" even while loading).
    expect(await screen.findByRole('heading', { name: 'Flowchart' })).toBeInTheDocument();

    const filterGroup = screen.getByRole('group', { name: 'Filter templates by category' });
    fireEvent.click(within(filterGroup).getByRole('button', { name: 'Engineering' }));
    expect(await screen.findByRole('heading', { name: 'Flowchart' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Brainstorming Board' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('img', { name: /template layout preview/i })).toBeInTheDocument();
  });

  it('InviteAcceptPage reads #token from URL hash, strips hash, previews via POST body, and accepts', async () => {
    vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValue(EDITOR_USER);
    const previewData: InvitationPreviewDTO = {
      workspaceName: 'Sync Lab',
      workspaceDescription: 'Realtime brainstorming space',
      coverKey: 'design-pink',
      visibility: 'TEAM',
      role: 'EDITOR',
      requiresEmailMatch: false,
      maskedEmail: null,
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      status: 'VALID',
    };
    const previewSpy = vi
      .spyOn(invitationService, 'previewInvitation')
      .mockResolvedValue(previewData);
    const acceptSpy = vi
      .spyOn(invitationService, 'acceptInvitation')
      .mockResolvedValue({ workspaceId: WS_ID, role: 'EDITOR', alreadyMember: false });
    vi.spyOn(workspaceService, 'fetchWorkspaceDetail').mockResolvedValue(
      makeWorkspaceDetail({ myRole: 'EDITOR' }),
    );
    vi.spyOn(workspaceService, 'fetchWorkspaceMembers').mockResolvedValue(MEMBERS);

    const rawToken = 'tok_hash_secret_123456789';
    window.history.pushState({}, '', `/invite#token=${rawToken}`);
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Join Sync Lab' })).toBeInTheDocument();
    });

    expect(previewSpy).toHaveBeenCalledWith(rawToken);
    expect(window.location.hash).toBe('');
    expect(window.location.search).toBe('');

    fireEvent.click(screen.getByRole('button', { name: 'Accept invitation' }));
    await waitFor(() => {
      expect(acceptSpy).toHaveBeenCalledWith(rawToken);
      expect(window.location.pathname).toBe(`/workspaces/${WS_ID}`);
    });
    expect(sessionStorage.getItem('sl_pending_invite_token')).toBeNull();
  });

  it('ExplorePage renders public read-only view for signed-out visitors and AppShell when signed in', async () => {
    const publicWs: WorkspaceSummaryDTO = {
      ...makeWorkspaceDetail({
        id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        name: 'Public Showcase',
        visibility: 'PUBLIC',
        myRole: null,
      }),
    };
    vi.spyOn(workspaceService, 'fetchExploreWorkspaces').mockResolvedValue({
      items: [publicWs],
      total: 1,
      page: 1,
      limit: 12,
      totalPages: 1,
    });

    vi.spyOn(authService, 'fetchCurrentUser').mockRejectedValue(new Error('Unauthenticated'));
    window.history.pushState({}, '', '/explore');
    const { unmount } = render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Public Showcase' })).toBeInTheDocument();
    });
    expect(screen.getByText('Public · Read-Only')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'More options for Public Showcase' }),
    ).not.toBeInTheDocument();
    unmount();

    vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValue(OWNER_USER);
    window.history.pushState({}, '', '/explore');
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Public Showcase' })).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'Open account menu' })).toBeInTheDocument();
  });
});
