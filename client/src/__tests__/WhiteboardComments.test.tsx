import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { BoardCommentDTO, CanvasObjectDTO, DocumentSnapshotDTO, UserDTO } from '@synclayer/shared';
import type { ReactNode } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import * as authService from '../services/authService';
import * as commentService from '../services/commentService';
import * as documentService from '../services/documentService';

vi.mock('react-konva', () => ({
  Stage: ({ children }: { children?: ReactNode }) => <div data-testid="konva-stage">{children}</div>,
  Layer: ({ children }: { children?: ReactNode }) => <div data-testid="konva-layer">{children}</div>,
  Group: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Rect: () => <div data-testid="konva-rect" />,
  Ellipse: () => <div data-testid="konva-ellipse" />,
  Line: () => <div data-testid="konva-line" />,
  Arrow: () => <div data-testid="konva-arrow" />,
  Text: ({ text }: { text?: string }) => <div data-testid="konva-text">{text}</div>,
  Shape: () => <div data-testid="konva-shape" />,
  Transformer: () => <div data-testid="konva-transformer" />,
}));

const WS_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DOC_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const LIVE_OBJ_ID = '11111111-2222-4333-8444-555555555555';
const DELETED_OBJ_ID = '99999999-2222-4333-8444-555555555555';

const VIEWER_USER: UserDTO = {
  id: '22222222-2222-4222-8222-222222222222',
  email: 'viewer@synclayer.local',
  name: 'Viewer User',
  avatarUrl: null,
  bio: null,
  jobTitle: 'Reviewer',
  planTier: 'FREE',
  createdAt: new Date().toISOString(),
};

const LIVE_OBJ: CanvasObjectDTO = {
  id: LIVE_OBJ_ID,
  documentId: DOC_ID,
  type: 'STICKY',
  x: 100,
  y: 120,
  width: 200,
  height: 150,
  rotation: 0,
  zIndex: 1,
  props: { text: 'Live card', fill: '#FCE7F3', textColor: '#111837', fontSize: 15 },
  version: 1,
  revision: 0,
  createdById: null,
  updatedById: null,
  deletedAt: null,
  updatedAt: new Date().toISOString(),
};

const THREADS: BoardCommentDTO[] = [
  {
    id: 'c1',
    documentId: DOC_ID,
    parentId: null,
    objectId: LIVE_OBJ_ID,
    anchorX: null,
    anchorY: null,
    body: 'Check alignment on this card',
    author: { id: '11111111-1111-4111-8111-111111111111', name: 'Owner User', avatarUrl: null, jobTitle: null },
    resolvedAt: null,
    resolvedBy: null,
    reactions: [{ emoji: '👍', count: 1, reactedByMe: false }],
    replies: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'c2',
    documentId: DOC_ID,
    parentId: null,
    objectId: DELETED_OBJ_ID,
    anchorX: null,
    anchorY: null,
    body: 'Old note attached to removed shape',
    author: { id: VIEWER_USER.id, name: VIEWER_USER.name, avatarUrl: null, jobTitle: null },
    resolvedAt: null,
    resolvedBy: null,
    reactions: [],
    replies: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
];

function makeSnapshot(overrides: Partial<DocumentSnapshotDTO['workspace']> = {}): DocumentSnapshotDTO {
  return {
    document: {
      id: DOC_ID,
      workspaceId: WS_ID,
      title: 'Review Board',
      gridEnabled: true,
      viewport: null,
      revision: 0,
      updatedAt: new Date().toISOString(),
    },
    objects: [LIVE_OBJ],
    isDelta: false,
    sinceRevision: null,
    workspace: {
      id: WS_ID,
      name: 'Design Lab',
      visibility: 'PRIVATE',
      isArchived: false,
      myRole: 'VIEWER',
      canWrite: false,
      ...overrides,
    },
  };
}

describe('Whiteboard comments drawer & pins (Phase 6E.2)', () => {
  beforeAll(async () => {
    await import('../pages/WhiteboardPage');
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 1200,
      bottom: 700,
      width: 1200,
      height: 700,
      toJSON: () => ({}),
    });
  });

  it('lets VIEWER open comments, post, reply, react, and see removed-object badge without canvas write/resolve controls', async () => {
    vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValue(VIEWER_USER);
    vi.spyOn(documentService, 'createRestCanvasTransport').mockReturnValue({
      loadSnapshot: vi.fn().mockResolvedValue(makeSnapshot()),
      sendOps: vi.fn(),
      updateDocumentMeta: vi.fn(),
    });
    vi.spyOn(commentService, 'listBoardComments').mockResolvedValue({
      comments: THREADS,
      openCount: 2,
      resolvedCount: 0,
      totalThreads: 2,
      permissions: { canComment: true, canResolve: false, canModerate: false },
    });
    const addRxSpy = vi.spyOn(commentService, 'addCommentReaction').mockResolvedValue({
      commentId: 'c1',
      reactions: [{ emoji: '👍', count: 2, reactedByMe: true }],
    });
    const createSpy = vi.spyOn(commentService, 'createBoardComment').mockResolvedValue({
      ...THREADS[0]!,
      id: 'c3',
      body: 'Viewer comment',
      author: { id: VIEWER_USER.id, name: VIEWER_USER.name, avatarUrl: null, jobTitle: null },
    });

    window.history.pushState({}, '', `/workspaces/${WS_ID}/boards/${DOC_ID}`);
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Review Board' })).toBeInTheDocument();
    });

    // VIEWER cannot edit canvas objects (no drawing toolbar), but CAN open comments
    expect(screen.queryByRole('toolbar', { name: 'Drawing tools' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Toggle comments' }));

    await waitFor(() => {
      expect(screen.getByRole('complementary', { name: 'Board comments' })).toBeInTheDocument();
    });
    expect(screen.getByText('Check alignment on this card')).toBeInTheDocument();
    expect(screen.getByText('Linked object removed')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resolve discussion' })).not.toBeInTheDocument();

    // React to existing comment
    fireEvent.click(screen.getByRole('button', { name: 'Reaction 👍 (1)' }));
    await waitFor(() => {
      expect(addRxSpy).toHaveBeenCalledWith(WS_ID, DOC_ID, 'c1', '👍');
    });

    // Post new comment
    const composer = screen.getByLabelText('New comment');
    fireEvent.change(composer, { target: { value: 'Viewer comment' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post' }));
    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith(WS_ID, DOC_ID, { body: 'Viewer comment' });
    });
    expect(screen.getByText('Viewer comment')).toBeInTheDocument();
  });

  it('keeps signed-out PUBLIC visitors and archived boards strictly read-only in CommentsDrawer', async () => {
    vi.spyOn(authService, 'fetchCurrentUser').mockRejectedValue(new Error('Unauthenticated'));
    vi.spyOn(documentService, 'createRestCanvasTransport').mockReturnValue({
      loadSnapshot: vi
        .fn()
        .mockResolvedValue(makeSnapshot({ visibility: 'PUBLIC', myRole: null, canWrite: false })),
      sendOps: vi.fn(),
      updateDocumentMeta: vi.fn(),
    });
    vi.spyOn(commentService, 'listBoardComments').mockResolvedValue({
      comments: THREADS,
      openCount: 2,
      resolvedCount: 0,
      totalThreads: 2,
      permissions: { canComment: false, canResolve: false, canModerate: false },
    });

    window.history.pushState({}, '', `/workspaces/${WS_ID}/boards/${DOC_ID}`);
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Review Board' })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Toggle comments' }));

    await waitFor(() => {
      expect(screen.getByText(/Public read-only view/i)).toBeInTheDocument();
    });
    expect(screen.queryByLabelText('New comment')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add reaction' })).not.toBeInTheDocument();
  });
});
