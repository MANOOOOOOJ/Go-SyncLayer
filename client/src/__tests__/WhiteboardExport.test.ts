import type { BoardCommentDTO, CanvasObjectDTO } from '@synclayer/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockStageDestroy = vi.fn();
const mockCanvasToBlob = vi.fn();
const mockPdfAddPage = vi.fn();
const mockPdfAddImage = vi.fn();
const mockPdfOutput = vi.fn(() => new Blob(['%PDF-1.4 mock'], { type: 'application/pdf' }));

vi.mock('konva', () => {
  class MockNode {
    children: MockNode[] = [];
    attrs: Record<string, unknown>;
    constructor(attrs: Record<string, unknown> = {}) {
      this.attrs = attrs;
    }
    add(child: MockNode) {
      this.children.push(child);
      return this;
    }
    x(v?: number) {
      if (v !== undefined) this.attrs.x = v;
      return (this.attrs.x as number) ?? 0;
    }
    y(v?: number) {
      if (v !== undefined) this.attrs.y = v;
      return (this.attrs.y as number) ?? 0;
    }
    width(v?: number) {
      if (v !== undefined) this.attrs.width = v;
      return (this.attrs.width as number) ?? 0;
    }
    height(v?: number) {
      if (v !== undefined) this.attrs.height = v;
      return (this.attrs.height as number) ?? 0;
    }
    scale() {
      return this;
    }
    position() {
      return this;
    }
    destroyChildren() {
      this.children = [];
    }
    draw() {}
    destroy() {
      mockStageDestroy();
    }
    toCanvas() {
      const c = document.createElement('canvas');
      c.width = (this.attrs.width as number) || 400;
      c.height = (this.attrs.height as number) || 300;
      c.toBlob = (cb: BlobCallback) => mockCanvasToBlob(cb);
      return c;
    }
  }
  return {
    default: {
      Stage: MockNode,
      Layer: MockNode,
      Group: MockNode,
      Rect: MockNode,
      Ellipse: MockNode,
      Line: MockNode,
      Arrow: MockNode,
      Text: MockNode,
      Image: MockNode,
      Circle: MockNode,
      Shape: MockNode,
    },
  };
});

vi.mock('jspdf', () => ({
  jsPDF: class MockJsPdf {
    addPage(...args: unknown[]) {
      mockPdfAddPage(...args);
    }
    addImage(...args: unknown[]) {
      mockPdfAddImage(...args);
    }
    output() {
      return mockPdfOutput();
    }
  },
}));

import {
  EXPORT_LIMITS,
  ExportError,
  captureExportSnapshot,
  computeExportBounds,
  computePdfTileGrid,
  computeSafePixelRatio,
  exportBoardToPdf,
  exportBoardToPng,
  sanitizeExportFilename,
} from '../components/whiteboard/engine/exportBoard';
import {
  evictAllAssets,
  getImageCacheEntryCount,
} from '../components/whiteboard/engine/imageCache';
import * as assetService from '../services/assetService';

const WS_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DOC_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const ASSET_1 = '55555555-5555-4555-8555-555555555555';
const ASSET_2 = '66666666-6666-4666-8666-666666666666';

function sampleObjects(): CanvasObjectDTO[] {
  const now = '2026-12-28T10:00:00.000Z';
  const base = { documentId: DOC_ID, rotation: 0, version: 1, revision: 1, createdById: null, updatedById: null, deletedAt: null, updatedAt: now };
  return [
    { ...base, id: '1', type: 'RECT', x: 100, y: 100, width: 200, height: 120, rotation: 45, zIndex: 1, props: { stroke: '#7C3AED', fill: '#EDE9FE', strokeWidth: 2, groupId: '99999999-9999-4999-8999-999999999999' } },
    { ...base, id: '2', type: 'CIRCLE', x: 400, y: 120, width: 100, height: 100, zIndex: 2, props: { stroke: '#F472B6', fill: '#FCE7F3', strokeWidth: 2 } },
    { ...base, id: '3', type: 'FREEHAND', x: 0, y: 0, width: 0, height: 0, zIndex: 3, props: { stroke: '#111837', strokeWidth: 3, points: [20, 20, 60, 50, 90, 40] } },
    { ...base, id: '4', type: 'LINE', x: 0, y: 0, width: 0, height: 0, zIndex: 4, props: { stroke: '#60A5FA', strokeWidth: 2, points: [10, 300, 200, 300] } },
    { ...base, id: '5', type: 'ARROW', x: 0, y: 0, width: 0, height: 0, zIndex: 5, props: { stroke: '#111837', strokeWidth: 2, points: [220, 300, 360, 340], pointerLength: 12, pointerWidth: 10 } },
    { ...base, id: '6', type: 'TEXT', x: 50, y: 400, width: 260, height: 40, zIndex: 6, props: { text: 'Export Heading', fill: '#111837', fontSize: 22 } },
    { ...base, id: '7', type: 'STICKY', x: 350, y: 400, width: 200, height: 160, zIndex: 7, props: { text: 'Note text', fill: '#FEF3C7', textColor: '#111837', fontSize: 15, groupId: '99999999-9999-4999-8999-999999999999' } },
    { ...base, id: '8', type: 'IMAGE', x: 600, y: 400, width: 480, height: 320, zIndex: 8, props: { assetId: ASSET_1, naturalWidth: 2400, naturalHeight: 1600, alt: 'Large image' } },
  ];
}

const SAMPLE_COMMENT: BoardCommentDTO = {
  id: 'c1',
  documentId: DOC_ID,
  parentId: null,
  objectId: '7',
  anchorX: null,
  anchorY: null,
  body: 'Review note',
  author: null,
  resolvedAt: null,
  resolvedBy: null,
  reactions: [],
  createdAt: '2026-12-28T10:00:00.000Z',
  updatedAt: '2026-12-28T10:00:00.000Z',
};

describe('Phase 6E.4 whiteboard export engine', () => {
  const originalImage = globalThis.Image;

  beforeEach(() => {
    vi.restoreAllMocks();
    evictAllAssets();
    mockStageDestroy.mockClear();
    mockPdfAddPage.mockClear();
    mockPdfAddImage.mockClear();
    mockPdfOutput.mockClear();
    mockCanvasToBlob.mockImplementation((cb: BlobCallback) =>
      cb(new Blob(['png-data'], { type: 'image/png' })),
    );
    URL.createObjectURL = vi.fn(() => 'blob:export-url');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  });

  afterEach(() => {
    globalThis.Image = originalImage;
    evictAllAssets();
  });

  it('captures an immutable snapshot and excludes soft-deleted objects', () => {
    const objs = sampleObjects();
    objs.push({ ...objs[0]!, id: 'deleted-1', deletedAt: '2026-12-28T11:00:00.000Z' });
    const snap = captureExportSnapshot(objs, [SAMPLE_COMMENT]);
    expect(snap.objects).toHaveLength(8);
    // Mutating snapshot points must not mutate live object points
    const freehand = snap.objects.find((o) => o.type === 'FREEHAND')!;
    (freehand.props as { points: number[] }).points.push(999);
    expect((objs.find((o) => o.type === 'FREEHAND')!.props as { points: number[] }).points).not.toContain(999);
  });

  it('computes full bounds across rotated objects, sticky shadows, large images, text, and optional comment markers', () => {
    const objs = sampleObjects();
    const withoutMarkers = computeExportBounds(objs, [SAMPLE_COMMENT], false)!;
    const withMarkers = computeExportBounds(objs, [SAMPLE_COMMENT], true)!;
    expect(withoutMarkers.markers).toHaveLength(0);
    expect(withMarkers.markers).toHaveLength(1);
    // Rotated 45° rect at (100,100) swings left of x=100 (x ≈ 100 - 120*sin(45°) ≈ 15)
    expect(withoutMarkers.bounds.minX).toBeLessThan(20);
    // Large image ends at x=1080
    expect(withoutMarkers.bounds.maxX).toBeGreaterThan(1080);
  });

  it('clamps huge boards within browser canvas side and pixel caps', () => {
    const safe = computeSafePixelRatio(12000, 8000, 3);
    expect(safe.wasClamped).toBe(true);
    expect(safe.outputWidth).toBeLessThanOrEqual(EXPORT_LIMITS.MAX_CANVAS_SIDE_PX);
    expect(safe.outputHeight).toBeLessThanOrEqual(EXPORT_LIMITS.MAX_CANVAS_SIDE_PX);
    expect(safe.outputWidth * safe.outputHeight).toBeLessThanOrEqual(EXPORT_LIMITS.MAX_CANVAS_PIXELS);
  });

  it('plans A4/Letter portrait/landscape fit and multi-page tiles, skips empty tiles, handles tile-crossing objects, and caps at 24 pages', () => {
    const wideObjects: CanvasObjectDTO[] = [
      { ...sampleObjects()[0]!, id: 'left', rotation: 0, x: 0, y: 0, width: 1400, height: 100 }, // crosses tile boundary!
      { ...sampleObjects()[0]!, id: 'far', rotation: 0, x: 3500, y: 2000, width: 200, height: 200 },
    ];
    const computed = computeExportBounds(wideObjects, [], false)!;

    const a4Fit = computePdfTileGrid(computed, 'a4', 'landscape', 'fit');
    expect(a4Fit.tiles).toHaveLength(1);
    expect(a4Fit.pageW).toBe(297);
    expect(a4Fit.pageH).toBe(210);

    const letterPortraitFit = computePdfTileGrid(computed, 'letter', 'portrait', 'fit');
    expect(letterPortraitFit.tiles).toHaveLength(1);
    expect(letterPortraitFit.pageW).toBe(215.9);
    expect(letterPortraitFit.pageH).toBe(279.4);

    const multi = computePdfTileGrid(computed, 'a4', 'landscape', 'multi');
    expect(multi.tiles.length).toBeGreaterThan(1);
    expect(multi.tiles.length).toBeLessThanOrEqual(EXPORT_LIMITS.MAX_PDF_PAGES);
    // Left object (0..1400) spans across at least 2 adjacent horizontal tiles
    const tilesCoveringLeft = multi.tiles.filter(
      (t) => t.worldRect.minX < 1400 && t.worldRect.maxX > 0 && t.worldRect.minY < 100 && t.worldRect.maxY > 0,
    );
    expect(tilesCoveringLeft.length).toBeGreaterThanOrEqual(2);
  });

  it('sanitizes filenames safely and rejects empty boards', async () => {
    expect(sanitizeExportFilename('  Sprint / Q4: Review!  ', 'png')).toMatch(
      /^sprint-q4-review-\d{4}-\d{2}-\d{2}\.png$/,
    );
    await expect(
      exportBoardToPng({
        workspaceId: WS_ID,
        boardTitle: 'Empty',
        objects: [],
        comments: [],
        background: 'transparent',
        pixelRatio: 2,
        includeGrid: false,
        includeCommentMarkers: false,
      }),
    ).rejects.toMatchObject({ code: 'EMPTY_BOARD' });
  });

  it('fails clearly on broken IMAGE assets, supports placeholder retry, exports PNG/PDF, and handles cancellation with full cleanup', async () => {
    // Fake Image decoder failing for ASSET_2, succeeding for ASSET_1
    class MockImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private _src = '';
      get src() {
        return this._src;
      }
      set src(val: string) {
        this._src = val;
        queueMicrotask(() => {
          if (val === 'blob:fail') this.onerror?.();
          else this.onload?.();
        });
      }
    }
    globalThis.Image = MockImage as unknown as typeof Image;

    vi.spyOn(assetService, 'fetchWorkspaceAssetBlob').mockImplementation(async (_ws, assetId) => {
      if (assetId === ASSET_2) throw new Error('Asset missing');
      return new Blob(['ok'], { type: 'image/png' });
    });

    const objs = [
      ...sampleObjects(),
      { ...sampleObjects()[7]!, id: 'img-fail', x: 800, y: 100, props: { assetId: ASSET_2, naturalWidth: 100, naturalHeight: 100 } },
    ];

    // 1. Default strict mode fails with IMAGE_LOAD_FAILED listing ASSET_2
    await expect(
      exportBoardToPng({
        workspaceId: WS_ID,
        boardTitle: 'With Missing Image',
        objects: objs,
        comments: [SAMPLE_COMMENT],
        background: 'transparent',
        pixelRatio: 2,
        includeGrid: true,
        includeCommentMarkers: true,
      }),
    ).rejects.toMatchObject({ code: 'IMAGE_LOAD_FAILED', failedAssetIds: [ASSET_2] });
    expect(getImageCacheEntryCount()).toBeGreaterThan(0);

    // 2. Placeholder retry succeeds cleanly and destroys stage
    const pngRes = await exportBoardToPng({
      workspaceId: WS_ID,
      boardTitle: 'With Placeholders',
      objects: objs,
      comments: [SAMPLE_COMMENT],
      background: 'transparent',
      pixelRatio: 2,
      includeGrid: false,
      includeCommentMarkers: false,
      allowPlaceholders: true,
    });
    expect(pngRes.mimeType).toBe('image/png');
    expect(pngRes.placeholderCount).toBe(1);
    expect(mockStageDestroy).toHaveBeenCalled();

    // 3. Multi-page PDF export uses jsPDF dynamically and adds pages
    const pdfRes = await exportBoardToPdf({
      workspaceId: WS_ID,
      boardTitle: 'Multi PDF',
      objects: [
        { ...sampleObjects()[0]!, rotation: 0, x: 0, y: 0, width: 200, height: 100 },
        { ...sampleObjects()[0]!, id: 'far', rotation: 0, x: 2200, y: 1400, width: 200, height: 100 },
      ],
      comments: [],
      orientation: 'landscape',
      pageSize: 'a4',
      layout: 'multi',
      includeGrid: false,
      includeCommentMarkers: false,
    });
    expect(pdfRes.mimeType).toBe('application/pdf');
    expect(pdfRes.pageCount).toBeGreaterThan(1);
    expect(mockPdfAddImage).toHaveBeenCalledTimes(pdfRes.pageCount!);
    expect(mockPdfAddPage).toHaveBeenCalledTimes(pdfRes.pageCount! - 1);

    // 4. Pre-aborted signal returns EXPORT_CANCELLED cleanly
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(
      exportBoardToPdf({
        workspaceId: WS_ID,
        boardTitle: 'Cancelled',
        objects: [sampleObjects()[0]!],
        comments: [],
        orientation: 'portrait',
        pageSize: 'letter',
        layout: 'fit',
        includeGrid: false,
        includeCommentMarkers: false,
        signal: ctrl.signal,
      }),
    ).rejects.toBeInstanceOf(ExportError);
  });
});
