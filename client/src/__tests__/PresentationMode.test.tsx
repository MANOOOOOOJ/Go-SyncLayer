import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { DocumentSnapshotDTO, UserDTO } from '@synclayer/shared';
import type { ReactNode } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import * as authService from '../services/authService';
import * as commentService from '../services/commentService';
import * as documentService from '../services/documentService';
import * as versionService from '../services/versionService';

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
  Image: () => <div data-testid="konva-image" />,
  Transformer: () => <div data-testid="konva-transformer" />,
}));

const WS_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DOC_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const VER_ID = '11111111-1111-4111-8111-111111111111';

const MOCK_USER: UserDTO = {
  id: '22222222-2222-4222-8222-222222222222',
  email: 'user@synclayer.local',
  name: 'Presenter User',
  avatarUrl: null,
  bio: null,
  jobTitle: null,
  planTier: 'FREE',
  createdAt: new Date().toISOString(),
};

function makeSnapshot(overrides: Partial<DocumentSnapshotDTO['workspace']> = {}): DocumentSnapshotDTO {
  return {
    document: {
      id: DOC_ID,
      workspaceId: WS_ID,
      title: 'Product Roadmap',
      gridEnabled: true,
      viewport: null,
      revision: 4,
      updatedAt: new Date().toISOString(),
    },
    objects: [
      {
        id: '33333333-3333-4333-8333-333333333333',
        documentId: DOC_ID,
        type: 'STICKY',
        x: 100,
        y: 120,
        width: 200,
        height: 150,
        rotation: 0,
        zIndex: 1,
        props: { text: 'Key Milestone', fill: '#FCE7F3', textColor: '#111837', fontSize: 15 },
        version: 1,
        revision: 4,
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
      name: 'Strategy Hub',
      visibility: 'TEAM',
      isArchived: false,
      myRole: 'OWNER',
      canWrite: true,
      ...overrides,
    },
  };
}

describe('Phase 6E.6 Presentation Mode', () => {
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
    vi.spyOn(versionService, 'listBoardVersions').mockResolvedValue({
      versions: [
        {
          id: VER_ID,
          documentId: DOC_ID,
          revision: 2,
          label: 'Roadmap v2',
          reason: 'MANUAL',
          objectCount: 1,
          createdBy: { id: MOCK_USER.id, name: MOCK_USER.name, avatarUrl: null, jobTitle: null },
          createdAt: new Date().toISOString(),
        },
      ],
      maxPerDocument: 50,
      autoIntervalRevisions: 25,
      currentRevision: 4,
    });
    vi.spyOn(versionService, 'getBoardVersionDetail').mockResolvedValue({
      version: {
        id: VER_ID,
        documentId: DOC_ID,
        revision: 2,
        label: 'Roadmap v2',
        reason: 'MANUAL',
        objectCount: 1,
        createdBy: { id: MOCK_USER.id, name: MOCK_USER.name, avatarUrl: null, jobTitle: null },
        createdAt: new Date().toISOString(),
      },
      currentRevision: 4,
      missingAssetIds: [],
      storageConfigured: false,
      snapshot: { schemaVersion: 1, gridEnabled: true, objects: [] },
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

  it('enforces read-only presentation, blocks editing shortcuts, preserves localStorage viewport, closes drawers/preview, announces state, and keeps 6E.5 working on exit', async () => {
    const savedVp = JSON.stringify({ x: 123, y: 45, scale: 0.8 });
    localStorage.setItem(`sl_viewport_${DOC_ID}`, savedVp);

    const sendOpsSpy = vi.fn();
    const metaSpy = vi.fn();
    vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValue(MOCK_USER);
    vi.spyOn(documentService, 'createRestCanvasTransport').mockReturnValue({
      loadSnapshot: vi.fn().mockResolvedValue(makeSnapshot({ myRole: 'OWNER', canWrite: true })),
      sendOps: sendOpsSpy,
      sendOpsKeepalive: vi.fn(() => true),
      updateDocumentMeta: metaSpy,
    });

    window.history.pushState({}, '', `/workspaces/${WS_ID}/boards/${DOC_ID}`);
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Product Roadmap' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Reset zoom to 100%' })).toHaveTextContent('80%');
    });

    // Open Version History and Version Preview -> entering Presentation via Shift+P closes both!
    fireEvent.click(screen.getByRole('button', { name: 'Version history' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Preview Roadmap v2/i })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /Preview Roadmap v2/i }));
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Version preview' })).toBeInTheDocument();
    });

    // Shift+P typed inside an input must NOT trigger Presentation Mode
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    fireEvent.keyDown(input, { key: 'P', shiftKey: true });
    expect(screen.queryByRole('region', { name: 'Presentation mode controls' })).not.toBeInTheDocument();
    input.remove();

    // Enter Presentation Mode with Shift+P
    fireEvent.keyDown(window, { key: 'P', shiftKey: true });
    await waitFor(() => {
      expect(screen.getByRole('region', { name: 'Presentation mode controls' })).toBeInTheDocument();
    });

    // Mutually exclusive: header, drawing toolbar, drawers, and preview are gone
    expect(screen.queryByRole('dialog', { name: 'Version preview' })).not.toBeInTheDocument();
    expect(screen.queryByRole('complementary', { name: 'Version history' })).not.toBeInTheDocument();
    expect(screen.queryByRole('toolbar', { name: 'Drawing tools' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Product Roadmap' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/Entered presentation mode/i);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Exit presentation mode (Escape)' })).toHaveFocus();
    });

    // Editing shortcuts & grid toggle MUST NOT mutate state or send /ops or PATCH
    fireEvent.keyDown(window, { key: 'r' });
    const ctrlA = new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, cancelable: true });
    window.dispatchEvent(ctrlA);
    expect(ctrlA.defaultPrevented).toBe(true);
    fireEvent.keyDown(window, { key: 'd', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'Delete' });
    fireEvent.keyDown(window, { key: 'g', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    fireEvent.keyDown(window, { key: '?' });
    fireEvent.click(screen.getByRole('button', { name: 'Toggle dot grid' }));
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).not.toBeInTheDocument();
    expect(sendOpsSpy).not.toHaveBeenCalled();
    expect(metaSpy).not.toHaveBeenCalled();
    expect(localStorage.getItem(`sl_viewport_${DOC_ID}`)).toBe(savedVp);

    // Escape exits and restores exact pre-presentation viewport (80%) without touching localStorage
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Presentation mode controls' })).not.toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'Reset zoom to 100%' })).toHaveTextContent('80%');
    expect(localStorage.getItem(`sl_viewport_${DOC_ID}`)).toBe(savedVp);
    expect(screen.getByRole('status')).toHaveTextContent(/Exited presentation mode/i);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Present board (Shift+P)' })).toHaveFocus();
    });

    // Verify zero writes occurred during presentation AND Phase 6E.5 Version History still works!
    expect(sendOpsSpy).not.toHaveBeenCalled();
    expect(metaSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Version history' }));
    await waitFor(() => {
      expect(screen.getByText('Roadmap v2')).toBeInTheDocument();
    });
  });

  it('keeps user-adjusted presentation zoom on exit without overwriting saved localStorage viewport, and supports EDITOR, VIEWER, and PUBLIC readers', async () => {
    const savedVp = JSON.stringify({ x: 50, y: 50, scale: 1 });
    localStorage.setItem(`sl_viewport_${DOC_ID}`, savedVp);

    for (const cfg of [
      { label: 'EDITOR', authed: true, role: 'EDITOR' as const, canWrite: true, visibility: 'TEAM' as const },
      { label: 'VIEWER', authed: true, role: 'VIEWER' as const, canWrite: false, visibility: 'TEAM' as const },
      { label: 'PUBLIC', authed: false, role: null, canWrite: false, visibility: 'PUBLIC' as const },
    ]) {
      vi.clearAllMocks();
      if (cfg.authed) {
        vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValue(MOCK_USER);
      } else {
        vi.spyOn(authService, 'fetchCurrentUser').mockRejectedValue(new Error('Guest'));
      }
      const sendOpsSpy = vi.fn();
      const metaSpy = vi.fn();
      vi.spyOn(documentService, 'createRestCanvasTransport').mockReturnValue({
        loadSnapshot: vi.fn().mockResolvedValue(
          makeSnapshot({ myRole: cfg.role, canWrite: cfg.canWrite, visibility: cfg.visibility }),
        ),
        sendOps: sendOpsSpy,
        sendOpsKeepalive: vi.fn(() => true),
        updateDocumentMeta: metaSpy,
      });

      window.history.pushState({}, '', `/workspaces/${WS_ID}/boards/${DOC_ID}`);
      const { unmount } = render(<App />);

      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Present board (Shift+P)' })).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: 'Present board (Shift+P)' }));
      expect(screen.getByRole('region', { name: 'Presentation mode controls' })).toBeInTheDocument();
      expect(screen.queryByRole('toolbar', { name: 'Drawing tools' })).not.toBeInTheDocument();

      // Deliberately adjust presentation zoom -> kept on exit in-memory, localStorage untouched
      const zoomBefore = screen.getByRole('button', { name: 'Reset zoom to 100%' }).textContent;
      fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
      const zoomAfter = screen.getByRole('button', { name: 'Reset zoom to 100%' }).textContent;
      expect(zoomAfter).not.toBe(zoomBefore);

      fireEvent.click(screen.getByRole('button', { name: 'Exit presentation mode (Escape)' }));
      await waitFor(() => {
        expect(screen.queryByRole('region', { name: 'Presentation mode controls' })).not.toBeInTheDocument();
      });
      expect(screen.getByRole('button', { name: 'Reset zoom to 100%' }).textContent).toBe(zoomAfter);
      expect(localStorage.getItem(`sl_viewport_${DOC_ID}`)).toBe(savedVp);
      expect(sendOpsSpy).not.toHaveBeenCalled();
      expect(metaSpy).not.toHaveBeenCalled();
      unmount();
    }
  });
});
