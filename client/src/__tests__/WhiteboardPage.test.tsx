import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { DocumentSnapshotDTO, UserDTO } from '@synclayer/shared';
import type { ReactNode } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import * as authService from '../services/authService';
import * as commentService from '../services/commentService';
import * as documentService from '../services/documentService';

// Lightweight react-konva stub for jsdom (canvas 2D rendering is verified in live browser QA).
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

const MOCK_USER: UserDTO = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'owner@synclayer.local',
  name: 'Owner User',
  avatarUrl: null,
  bio: null,
  jobTitle: 'Architect',
  planTier: 'FREE',
  createdAt: new Date().toISOString(),
};

function makeSnapshot(overrides: Partial<DocumentSnapshotDTO['workspace']> = {}): DocumentSnapshotDTO {
  return {
    document: {
      id: DOC_ID,
      workspaceId: WS_ID,
      title: 'Main Board',
      gridEnabled: true,
      viewport: null,
      revision: 0,
      updatedAt: new Date().toISOString(),
    },
    objects: [
      {
        id: '11111111-2222-4333-8444-555555555555',
        documentId: DOC_ID,
        type: 'STICKY',
        x: 60,
        y: 120,
        width: 210,
        height: 160,
        rotation: 0,
        zIndex: 1,
        props: { text: 'Hello Board', fill: '#FCE7F3', textColor: '#111837', fontSize: 15 },
        version: 1,
        revision: 0,
        createdById: MOCK_USER.id,
        updatedById: MOCK_USER.id,
        deletedAt: null,
        updatedAt: new Date().toISOString(),
      },
      {
        id: '22222222-3333-4444-8555-666666666666',
        documentId: DOC_ID,
        type: 'RECT',
        x: 320,
        y: 120,
        width: 180,
        height: 120,
        rotation: 0,
        zIndex: 2,
        props: { stroke: '#7C3AED', fill: '#EDE9FE', strokeWidth: 2 },
        version: 1,
        revision: 0,
        createdById: MOCK_USER.id,
        updatedById: MOCK_USER.id,
        deletedAt: null,
        updatedAt: new Date().toISOString(),
      },
    ],
    isDelta: false,
    sinceRevision: null,
    workspace: {
      id: WS_ID,
      name: 'Design Lab',
      visibility: 'TEAM',
      isArchived: false,
      myRole: 'OWNER',
      canWrite: true,
      ...overrides,
    },
  };
}

describe('WhiteboardPage persistence, history & standardized shortcuts (6C final + 6D)', () => {
  beforeAll(async () => {
    // Pre-warm lazy route transform so Vitest's on-demand TS compilation doesn't eat waitFor's 1s budget.
    await import('../pages/WhiteboardPage');
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    vi.spyOn(commentService, 'listBoardComments').mockResolvedValue({
      comments: [],
      openCount: 0,
      resolvedCount: 0,
      totalThreads: 0,
      permissions: { canComment: true, canResolve: true, canModerate: true },
    });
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

  it('shows Saved badge, Undo/Redo, delta Sync button, and standardized shortcuts (P/H Pan, F Freehand)', async () => {
    vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValue(MOCK_USER);
    const snapSpy = vi.fn().mockResolvedValue(makeSnapshot());
    const metaSpy = vi.fn().mockResolvedValue(makeSnapshot().document);
    vi.spyOn(documentService, 'createRestCanvasTransport').mockReturnValue({
      loadSnapshot: snapSpy,
      sendOps: vi.fn(),
      sendOpsKeepalive: vi.fn(() => true),
      updateDocumentMeta: metaSpy,
    });

    window.history.pushState({}, '', `/workspaces/${WS_ID}/boards/${DOC_ID}`);
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Main Board' })).toBeInTheDocument();
      expect(screen.getByTestId('konva-stage')).toBeInTheDocument();
    });
    expect(screen.getByText('Hello Board')).toBeInTheDocument();
    expect(screen.getByText('Saved')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undo (Ctrl+Z)' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Redo (Ctrl+Shift+Z)' })).toBeDisabled();

    // 6E.5: Authenticated members see Version history button
    expect(screen.getByRole('button', { name: 'Version history' })).toBeInTheDocument();

    // Standardized shortcuts: F -> Freehand, P -> Pan, H -> optional Pan alias, Escape -> Select
    fireEvent.keyDown(window, { key: 'f' });
    expect(screen.getByRole('button', { name: 'Freehand (F)' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('toolbar', { name: 'Style and selection controls' })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'p' });
    expect(screen.getByRole('button', { name: 'Pan (P)' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.keyDown(window, { key: 'r' });
    expect(screen.getByRole('button', { name: 'Rectangle (R)' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.keyDown(window, { key: 'h' });
    expect(screen.getByRole('button', { name: 'Pan (P)' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Select (V)' })).toHaveAttribute('aria-pressed', 'true');

    // Delta sync button calls transport.loadSnapshot with current revision (0) and AbortSignal
    fireEvent.click(screen.getByRole('button', { name: 'Sync latest changes' }));
    await waitFor(() => {
      expect(snapSpy).toHaveBeenCalledWith(0, expect.any(AbortSignal));
    });

    // Grid toggle persists for writers; viewport saves locally
    fireEvent.click(screen.getByRole('button', { name: 'Toggle dot grid' }));
    await waitFor(() => {
      expect(metaSpy).toHaveBeenCalledWith({ gridEnabled: false });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(localStorage.getItem(`sl_viewport_${DOC_ID}`)).not.toBeNull();

    // 6E.1: Keyboard shortcuts help panel opens via `?` and closes on Escape
    fireEvent.keyDown(window, { key: '?' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Keyboard shortcuts' })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    // 6E.1: Ctrl+A selects all 2 objects, Ctrl+G groups, Ctrl+D duplicates
    fireEvent.keyDown(window, { key: 'a', ctrlKey: true });
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Group selection (Ctrl+G)' })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'g', ctrlKey: true });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Ungroup selection (Ctrl+Shift+G)' })).toBeInTheDocument();
    });

    fireEvent.keyDown(window, { key: 'd', ctrlKey: true });
    await waitFor(() => {
      expect(screen.getByText(/4 objects/)).toBeInTheDocument();
    });

    // Shortcut guard: typing inside an input must not switch tools
    const dummyInput = document.createElement('input');
    document.body.appendChild(dummyInput);
    dummyInput.focus();
    fireEvent.keyDown(dummyInput, { key: 'f' });
    expect(screen.getByRole('button', { name: 'Select (V)' })).toHaveAttribute('aria-pressed', 'true');
    dummyInput.remove();
  });

  it('hides drawing toolbar and Undo/Redo for signed-out PUBLIC viewers and never calls PATCH', async () => {
    vi.spyOn(authService, 'fetchCurrentUser').mockRejectedValue(new Error('Unauthenticated'));
    const metaSpy = vi.fn();
    vi.spyOn(documentService, 'createRestCanvasTransport').mockReturnValue({
      loadSnapshot: vi
        .fn()
        .mockResolvedValue(makeSnapshot({ visibility: 'PUBLIC', myRole: null, canWrite: false })),
      sendOps: vi.fn(),
      sendOpsKeepalive: vi.fn(() => true),
      updateDocumentMeta: metaSpy,
    });

    window.history.pushState({}, '', `/workspaces/${WS_ID}/boards/${DOC_ID}`);
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Main Board' })).toBeInTheDocument();
    });
    expect(screen.getByText('Read-only')).toBeInTheDocument();
    expect(screen.queryByRole('toolbar', { name: 'Drawing tools' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo (Ctrl+Z)' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Version history' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Toggle dot grid' }));
    expect(metaSpy).not.toHaveBeenCalled();
  });

  it('hides drawing toolbar and shows Archived · Read-only badge when workspace is archived', async () => {
    vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValue(MOCK_USER);
    vi.spyOn(documentService, 'createRestCanvasTransport').mockReturnValue({
      loadSnapshot: vi.fn().mockResolvedValue(makeSnapshot({ isArchived: true, canWrite: false })),
      sendOps: vi.fn(),
      sendOpsKeepalive: vi.fn(() => true),
      updateDocumentMeta: vi.fn(),
    });

    window.history.pushState({}, '', `/workspaces/${WS_ID}/boards/${DOC_ID}`);
    render(<App />);

    await waitFor(() => {
      expect(screen.getByText('Archived · Read-only')).toBeInTheDocument();
    });
    expect(screen.queryByRole('toolbar', { name: 'Drawing tools' })).not.toBeInTheDocument();
  });
});
