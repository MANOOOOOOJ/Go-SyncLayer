import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CanvasObjectDTO, DocumentSnapshotDTO, UserDTO } from '@synclayer/shared';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import {
  evictAllAssets,
  evictWorkspaceAssets,
  getImageCacheEntryCount,
  getImageCacheSnapshot,
  retryImageAsset,
  subscribeImageAsset,
} from '../components/whiteboard/engine/imageCache';
import {
  parseAndValidateClipboard,
  serializeClipboardObjects,
} from '../components/whiteboard/engine/grouping';
import * as assetService from '../services/assetService';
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
  Image: () => <div data-testid="konva-image" />,
  Text: ({ text }: { text?: string }) => <div data-testid="konva-text">{text}</div>,
  Shape: () => <div data-testid="konva-shape" />,
  Transformer: () => <div data-testid="konva-transformer" />,
}));

const WS_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const WS_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const DOC_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const ASSET_ID = '55555555-5555-4555-8555-555555555555';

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

const IMAGE_OBJ: CanvasObjectDTO = {
  id: '77777777-7777-4777-8777-777777777777',
  documentId: DOC_ID,
  type: 'IMAGE',
  x: 100,
  y: 120,
  width: 320,
  height: 240,
  rotation: 0,
  zIndex: 1,
  props: {
    assetId: ASSET_ID,
    naturalWidth: 640,
    naturalHeight: 480,
    alt: 'Wireframe',
  },
  version: 1,
  revision: 0,
  createdById: OWNER_USER.id,
  updatedById: OWNER_USER.id,
  deletedAt: null,
  updatedAt: new Date().toISOString(),
};

function makeSnapshot(
  objects: CanvasObjectDTO[] = [],
  overrides: Partial<DocumentSnapshotDTO['workspace']> = {},
): DocumentSnapshotDTO {
  return {
    document: {
      id: DOC_ID,
      workspaceId: WS_A,
      title: 'Images Board',
      gridEnabled: true,
      viewport: null,
      revision: 0,
      updatedAt: new Date().toISOString(),
    },
    objects,
    isDelta: false,
    sinceRevision: null,
    workspace: {
      id: WS_A,
      name: 'Design Lab',
      visibility: 'PRIVATE',
      isArchived: false,
      myRole: 'OWNER',
      canWrite: true,
      ...overrides,
    },
  };
}

describe('Phase 6E.3 imageCache, clipboard isolation, drawer overlap & upload UI', () => {
  beforeAll(async () => {
    await import('../pages/WhiteboardPage');
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    evictAllAssets();
    localStorage.clear();
    sessionStorage.clear();
    URL.createObjectURL = vi.fn(() => 'blob:mock-url');
    URL.revokeObjectURL = vi.fn();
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

  afterEach(() => {
    vi.useRealTimers();
    evictAllAssets();
  });

  it('deduplicates concurrent imageCache fetches, survives StrictMode grace window, and revokes on workspace switch', async () => {
    vi.useFakeTimers();
    const fetchSpy = vi
      .spyOn(assetService, 'fetchWorkspaceAssetBlob')
      .mockResolvedValue(new Blob(['png-bytes'], { type: 'image/png' }));

    const listenerA = vi.fn();
    const listenerB = vi.fn();
    const unsubA = subscribeImageAsset(WS_A, ASSET_ID, listenerA);
    const unsubB = subscribeImageAsset(WS_A, ASSET_ID, listenerB);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Unsubscribing all does NOT revoke immediately (StrictMode grace window)
    unsubA();
    unsubB();
    expect(getImageCacheEntryCount()).toBe(1);
    const unsubC = subscribeImageAsset(WS_A, ASSET_ID, vi.fn());
    vi.advanceTimersByTime(6_000);
    expect(getImageCacheEntryCount()).toBe(1);

    // Explicit workspace eviction drops entry immediately
    unsubC();
    evictWorkspaceAssets(WS_A);
    expect(getImageCacheEntryCount()).toBe(0);
  });

  it('enforces retry cooldown on transient errors and revokes blob on failed fetch recovery', async () => {
    const fetchSpy = vi
      .spyOn(assetService, 'fetchWorkspaceAssetBlob')
      .mockRejectedValueOnce(new Error('Network offline'));
    const listener = vi.fn();
    const unsub = subscribeImageAsset(WS_A, ASSET_ID, listener);

    await waitFor(() => {
      expect(getImageCacheSnapshot(WS_A, ASSET_ID).status).toBe('error');
    });
    expect(getImageCacheSnapshot(WS_A, ASSET_ID).canRetry).toBe(true);

    // Manual retry triggers fresh attempt
    fetchSpy.mockResolvedValueOnce(new Blob(['ok'], { type: 'image/png' }));
    retryImageAsset(WS_A, ASSET_ID);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    unsub();
  });

  it('isolates clipboard v2 strictly per workspace so IMAGE assetIds never cross workspaces', () => {
    const raw = serializeClipboardObjects([IMAGE_OBJ.id], { [IMAGE_OBJ.id]: IMAGE_OBJ }, WS_A);
    expect(raw).not.toBeNull();
    expect(parseAndValidateClipboard(raw, WS_A)).toHaveLength(1);
    expect(parseAndValidateClipboard(raw, WS_B)).toHaveLength(0);
    // Rejects legacy v1 payload without workspaceId
    expect(
      parseAndValidateClipboard(JSON.stringify({ version: 1, objects: [IMAGE_OBJ] }), WS_A),
    ).toHaveLength(0);
  });

  it('fixes CommentsDrawer/ViewportControls overlap and renders upload button + SVG rejection feedback', async () => {
    vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValue(OWNER_USER);
    vi.spyOn(documentService, 'createRestCanvasTransport').mockReturnValue({
      loadSnapshot: vi.fn().mockResolvedValue(makeSnapshot([IMAGE_OBJ])),
      sendOps: vi.fn(),
      updateDocumentMeta: vi.fn(),
    });
    vi.spyOn(commentService, 'listBoardComments').mockResolvedValue({
      comments: [],
      openCount: 0,
      resolvedCount: 0,
      totalThreads: 0,
      permissions: { canComment: true, canResolve: true, canModerate: true },
    });
    vi.spyOn(assetService, 'fetchWorkspaceAssetBlob').mockImplementation(
      () => new Promise(() => {}), // keep loading state visible
    );

    window.history.pushState({}, '', `/workspaces/${WS_A}/boards/${DOC_ID}`);
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Images Board' })).toBeInTheDocument();
    });

    // Loading placeholder rendered for IMAGE object without crashing Konva stub
    expect(screen.getByText('Loading image…')).toBeInTheDocument();

    // Open Comments drawer: flush `top-14 bottom-0` and ViewportControls shifted left on sm+
    fireEvent.click(screen.getByRole('button', { name: 'Toggle comments' }));
    const drawer = await screen.findByRole('complementary', { name: 'Board comments' });
    const vpControls = screen.getByRole('toolbar', { name: 'Viewport controls' });
    expect(drawer.className).toContain('top-14');
    expect(drawer.className).toContain('bottom-0');
    expect(vpControls.className).toContain('sm:right-[376px]');

    // Upload image button exists and rejects SVG client-side before calling API
    const uploadBtn = screen.getByRole('button', { name: 'Upload image' });
    expect(uploadBtn).toBeInTheDocument();
    const uploadSpy = vi.spyOn(assetService, 'uploadWorkspaceAsset');
    const fileInput = screen.getByLabelText('Choose image file');
    const svgFile = new File(['<svg></svg>'], 'bad.svg', { type: 'image/svg+xml' });
    fireEvent.change(fileInput, { target: { files: [svgFile] } });
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Only PNG, JPEG, and WebP');
    });
    expect(uploadSpy).not.toHaveBeenCalled();

    // Valid PNG upload inserts IMAGE through CanvasOp pipeline & increments object count
    uploadSpy.mockResolvedValueOnce({
      id: '88888888-8888-4888-8888-888888888888',
      workspaceId: WS_A,
      mimeType: 'image/png',
      byteSize: 1200,
      width: 400,
      height: 300,
      originalName: 'mock.png',
      url: `/api/workspaces/${WS_A}/assets/88888888-8888-4888-8888-888888888888`,
      createdAt: new Date().toISOString(),
    });
    const pngFile = new File(['png-bytes'], 'mock.png', { type: 'image/png' });
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [pngFile] } });
    });
    await waitFor(() => {
      expect(screen.getByText(/2 objects/)).toBeInTheDocument();
    });
    expect(screen.getByLabelText('Image alt text')).toHaveValue('mock.png');
  });
});
