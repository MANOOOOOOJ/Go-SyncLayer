import type { BoardCommentDTO, CanvasObjectDTO, ImageProps } from '@synclayer/shared';
import Konva from 'konva';
import { getObjectBounds, rectsIntersect, type WorldRect } from './geometry';
import { ensureImageAssetsLoaded } from './imageCache';
import {
  createExportCommentMarkerGroup,
  createExportDotGridShape,
  createExportNodeForObject,
  resolveOpenCommentMarkers,
  type CommentMarkerPosition,
} from './exportRenderer';

export type ExportBackground = 'white' | 'transparent';
export type ExportPixelRatio = 1 | 2 | 3;
export type PdfOrientation = 'landscape' | 'portrait';
export type PdfPageSize = 'a4' | 'letter';
export type PdfLayoutMode = 'fit' | 'multi';

export const EXPORT_LIMITS = {
  MAX_CANVAS_SIDE_PX: 8192,
  MAX_CANVAS_PIXELS: 25_000_000,
  MAX_PDF_PAGES: 24,
  DEFAULT_PADDING_PX: 32,
  PDF_MARGIN_MM: 10,
  BUILD_CHUNK_SIZE: 150,
} as const;

const PAGE_DIMENSIONS_MM: Record<PdfPageSize, { short: number; long: number }> = {
  a4: { short: 210, long: 297 },
  letter: { short: 215.9, long: 279.4 },
};

export type ExportErrorCode =
  | 'EMPTY_BOARD'
  | 'IMAGE_LOAD_FAILED'
  | 'EXPORT_CANCELLED'
  | 'CANVAS_ERROR'
  | 'PDF_ERROR';

export class ExportError extends Error {
  public readonly code: ExportErrorCode;
  public readonly failedAssetIds: string[];

  constructor(code: ExportErrorCode, message: string, failedAssetIds: string[] = []) {
    super(message);
    this.name = 'ExportError';
    this.code = code;
    this.failedAssetIds = failedAssetIds;
  }
}

export interface ExportSnapshot {
  objects: CanvasObjectDTO[];
  comments: BoardCommentDTO[];
}

export interface ExportProgress {
  phase: 'preparing' | 'images' | 'rendering' | 'encoding' | 'done';
  message: string;
  current?: number;
  total?: number;
}

export interface PngExportOptions {
  workspaceId: string;
  boardTitle: string;
  objects: readonly CanvasObjectDTO[];
  comments: readonly BoardCommentDTO[];
  background: ExportBackground;
  pixelRatio: ExportPixelRatio;
  includeGrid: boolean;
  includeCommentMarkers: boolean;
  allowPlaceholders?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: ExportProgress) => void;
}

export interface PdfExportOptions {
  workspaceId: string;
  boardTitle: string;
  objects: readonly CanvasObjectDTO[];
  comments: readonly BoardCommentDTO[];
  orientation: PdfOrientation;
  pageSize: PdfPageSize;
  layout: PdfLayoutMode;
  includeGrid: boolean;
  includeCommentMarkers: boolean;
  allowPlaceholders?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: ExportProgress) => void;
}

export interface ExportResult {
  filename: string;
  mimeType: string;
  byteSize: number;
  width?: number;
  height?: number;
  effectivePixelRatio?: number;
  wasClamped?: boolean;
  pageCount?: number;
  placeholderCount: number;
}

/**
 * Takes a consistent detached snapshot of active objects & comments at export start
 * so concurrent edits or React re-renders cannot corrupt or mutate export input.
 */
export function captureExportSnapshot(
  objects: readonly CanvasObjectDTO[],
  comments: readonly BoardCommentDTO[],
): ExportSnapshot {
  const active = objects
    .filter((o) => o.deletedAt === null)
    .sort((a, b) => (a.zIndex !== b.zIndex ? a.zIndex - b.zIndex : a.id < b.id ? -1 : 1))
    .map((o) => ({
      ...o,
      props: {
        ...o.props,
        ...('points' in o.props && Array.isArray(o.props.points)
          ? { points: o.props.points.slice() }
          : {}),
      },
    }));

  const clonedComments = comments
    .filter((c) => c.parentId === null && c.resolvedAt === null)
    .map((c) => ({ ...c }));

  return { objects: active, comments: clonedComments };
}

function getRotatedObjectBounds(obj: CanvasObjectDTO): WorldRect {
  const base = getObjectBounds(obj);
  const angleRad = ((obj.rotation ?? 0) * Math.PI) / 180;
  let minX = base.minX;
  let minY = base.minY;
  let maxX = base.maxX;
  let maxY = base.maxY;

  if (Math.abs(angleRad) > 0.0001 && obj.type !== 'FREEHAND' && obj.type !== 'LINE' && obj.type !== 'ARROW') {
    const cos = Math.cos(angleRad);
    const sin = Math.sin(angleRad);
    const corners = [
      { dx: 0, dy: 0 },
      { dx: obj.width, dy: 0 },
      { dx: obj.width, dy: obj.height },
      { dx: 0, dy: obj.height },
    ];
    minX = Number.POSITIVE_INFINITY;
    minY = Number.POSITIVE_INFINITY;
    maxX = Number.NEGATIVE_INFINITY;
    maxY = Number.NEGATIVE_INFINITY;
    for (const c of corners) {
      const px = obj.x + c.dx * cos - c.dy * sin;
      const py = obj.y + c.dx * sin + c.dy * cos;
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
  }

  // Expand slightly for sticky drop-shadow blur/offset and stroke/arrow caps.
  const extraPad = obj.type === 'STICKY' ? 22 : obj.type === 'ARROW' ? 14 : 6;
  return {
    minX: minX - extraPad,
    minY: minY - extraPad,
    maxX: maxX + extraPad,
    maxY: maxY + extraPad,
  };
}

export interface ComputedExportBounds {
  bounds: WorldRect;
  width: number;
  height: number;
  objectBounds: WorldRect[];
  markers: CommentMarkerPosition[];
}

export function computeExportBounds(
  objects: readonly CanvasObjectDTO[],
  comments: readonly BoardCommentDTO[],
  includeCommentMarkers: boolean,
  padding = EXPORT_LIMITS.DEFAULT_PADDING_PX,
): ComputedExportBounds | null {
  if (objects.length === 0) return null;

  const objectBounds: WorldRect[] = [];
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  const objectsById = new Map<string, CanvasObjectDTO>();
  for (const obj of objects) {
    objectsById.set(obj.id, obj);
    const b = getRotatedObjectBounds(obj);
    objectBounds.push(b);
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }

  const markers = includeCommentMarkers ? resolveOpenCommentMarkers(comments, objectsById) : [];
  for (const m of markers) {
    const mb: WorldRect = { minX: m.x - 16, minY: m.y - 16, maxX: m.x + 16, maxY: m.y + 16 };
    objectBounds.push(mb);
    if (mb.minX < minX) minX = mb.minX;
    if (mb.minY < minY) minY = mb.minY;
    if (mb.maxX > maxX) maxX = mb.maxX;
    if (mb.maxY > maxY) maxY = mb.maxY;
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;

  const bounds: WorldRect = {
    minX: minX - padding,
    minY: minY - padding,
    maxX: maxX + padding,
    maxY: maxY + padding,
  };
  return {
    bounds,
    width: Math.max(1, Math.ceil(bounds.maxX - bounds.minX)),
    height: Math.max(1, Math.ceil(bounds.maxY - bounds.minY)),
    objectBounds,
    markers,
  };
}

export interface SafeCanvasPlan {
  effectivePixelRatio: number;
  outputWidth: number;
  outputHeight: number;
  wasClamped: boolean;
}

export function computeSafePixelRatio(
  worldWidth: number,
  worldHeight: number,
  requestedRatio: number,
): SafeCanvasPlan {
  const safeW = Math.max(1, worldWidth);
  const safeH = Math.max(1, worldHeight);
  const sideRatio = Math.min(
    EXPORT_LIMITS.MAX_CANVAS_SIDE_PX / safeW,
    EXPORT_LIMITS.MAX_CANVAS_SIDE_PX / safeH,
  );
  const areaRatio = Math.sqrt(EXPORT_LIMITS.MAX_CANVAS_PIXELS / (safeW * safeH));
  const maxSafeRatio = Math.min(sideRatio, areaRatio);
  const effectivePixelRatio = Math.min(requestedRatio, maxSafeRatio);
  const clamped = Math.max(0.05, Math.floor(effectivePixelRatio * 100) / 100);
  const outputWidth = Math.max(1, Math.round(safeW * clamped));
  const outputHeight = Math.max(1, Math.round(safeH * clamped));

  return {
    effectivePixelRatio: clamped,
    outputWidth,
    outputHeight,
    wasClamped: clamped + 0.005 < requestedRatio,
  };
}

export function getPdfPageDimensionsMm(
  pageSize: PdfPageSize,
  orientation: PdfOrientation,
): { pageW: number; pageH: number; printableW: number; printableH: number; marginMm: number } {
  const dims = PAGE_DIMENSIONS_MM[pageSize];
  const pageW = orientation === 'landscape' ? dims.long : dims.short;
  const pageH = orientation === 'landscape' ? dims.short : dims.long;
  const marginMm = EXPORT_LIMITS.PDF_MARGIN_MM;
  return {
    pageW,
    pageH,
    printableW: pageW - marginMm * 2,
    printableH: pageH - marginMm * 2,
    marginMm,
  };
}

export interface PdfTilePlan {
  pageW: number;
  pageH: number;
  marginMm: number;
  printableW: number;
  printableH: number;
  tiles: Array<{
    worldRect: WorldRect;
    drawWidthMm: number;
    drawHeightMm: number;
    offsetXmm: number;
    offsetYmm: number;
  }>;
}

export function computePdfTileGrid(
  computed: ComputedExportBounds,
  pageSize: PdfPageSize,
  orientation: PdfOrientation,
  layout: PdfLayoutMode,
): PdfTilePlan {
  const { pageW, pageH, printableW, printableH, marginMm } = getPdfPageDimensionsMm(
    pageSize,
    orientation,
  );

  if (layout === 'fit') {
    const scale = Math.min(printableW / computed.width, printableH / computed.height);
    const drawWidthMm = computed.width * scale;
    const drawHeightMm = computed.height * scale;
    return {
      pageW,
      pageH,
      marginMm,
      printableW,
      printableH,
      tiles: [
        {
          worldRect: computed.bounds,
          drawWidthMm,
          drawHeightMm,
          offsetXmm: marginMm + (printableW - drawWidthMm) / 2,
          offsetYmm: marginMm + (printableH - drawHeightMm) / 2,
        },
      ],
    };
  }

  // Multi-page readable poster: start around ~100% natural scale (3.78 px per mm) and
  // gracefully enlarge tile world coverage until non-empty pages fit <= MAX_PDF_PAGES.
  let tileWorldW = printableW * 3.8;
  let tileWorldH = printableH * 3.8;
  let tiles: PdfTilePlan['tiles'] = [];

  for (let attempt = 0; attempt < 16; attempt += 1) {
    const cols = Math.max(1, Math.ceil(computed.width / tileWorldW));
    const rows = Math.max(1, Math.ceil(computed.height / tileWorldH));
    const candidate: PdfTilePlan['tiles'] = [];

    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < cols; col += 1) {
        const minX = computed.bounds.minX + col * tileWorldW;
        const minY = computed.bounds.minY + row * tileWorldH;
        const worldRect: WorldRect = {
          minX,
          minY,
          maxX: minX + tileWorldW,
          maxY: minY + tileWorldH,
        };
        const hasContent = computed.objectBounds.some((b) => rectsIntersect(worldRect, b));
        if (!hasContent) continue;
        candidate.push({
          worldRect,
          drawWidthMm: printableW,
          drawHeightMm: printableH,
          offsetXmm: marginMm,
          offsetYmm: marginMm,
        });
      }
    }

    tiles = candidate;
    if (candidate.length <= EXPORT_LIMITS.MAX_PDF_PAGES) break;
    tileWorldW *= 1.35;
    tileWorldH *= 1.35;
  }

  // Fallback safety if somehow still empty.
  if (tiles.length === 0) {
    return computePdfTileGrid(computed, pageSize, orientation, 'fit');
  }

  return { pageW, pageH, marginMm, printableW, printableH, tiles };
}

export function sanitizeExportFilename(title: string, extension: 'png' | 'pdf'): string {
  const slug =
    title
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'synclayer-board';
  const date = new Date().toISOString().slice(0, 10);
  return `${slug}-${date}.${extension}`;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new ExportError('EXPORT_CANCELLED', 'Export cancelled.');
  }
}

function yieldToMain(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Defer revoke slightly so Safari finishes reading the blob stream.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new ExportError('CANVAS_ERROR', 'Browser failed to encode the PNG image.'));
    }, 'image/png');
  });
}

function releaseCanvasBuffer(canvas: HTMLCanvasElement | null): void {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

async function populateContentLayer(
  layer: Konva.Layer,
  objects: readonly CanvasObjectDTO[],
  loadedImages: ReadonlyMap<string, HTMLImageElement>,
  markers: readonly CommentMarkerPosition[],
  signal?: AbortSignal,
): Promise<void> {
  for (let i = 0; i < objects.length; i += 1) {
    throwIfAborted(signal);
    const node = createExportNodeForObject(objects[i]!, loadedImages);
    if (node) layer.add(node);
    if ((i + 1) % EXPORT_LIMITS.BUILD_CHUNK_SIZE === 0) {
      await yieldToMain();
    }
  }
  for (const marker of markers) {
    layer.add(createExportCommentMarkerGroup(marker));
  }
}

export async function exportBoardToPng(options: PngExportOptions): Promise<ExportResult> {
  const { signal, onProgress } = options;
  onProgress?.({ phase: 'preparing', message: 'Preparing board snapshot…' });
  throwIfAborted(signal);

  const snapshot = captureExportSnapshot(options.objects, options.comments);
  const computed = computeExportBounds(
    snapshot.objects,
    snapshot.comments,
    options.includeCommentMarkers,
  );
  if (!computed) {
    throw new ExportError('EMPTY_BOARD', 'Add at least one object to this board before exporting.');
  }

  const safePlan = computeSafePixelRatio(computed.width, computed.height, options.pixelRatio);
  const imageAssetIds = snapshot.objects
    .filter((o) => o.type === 'IMAGE')
    .map((o) => (o.props as ImageProps).assetId);

  let imageHandle: Awaited<ReturnType<typeof ensureImageAssetsLoaded>> | null = null;
  let container: HTMLDivElement | null = null;
  let stage: Konva.Stage | null = null;
  let outputCanvas: HTMLCanvasElement | null = null;

  try {
    try {
      await document.fonts?.ready;
    } catch {
      // Ignore environments without FontFaceSet.
    }
    throwIfAborted(signal);

    if (imageAssetIds.length > 0) {
      onProgress?.({
        phase: 'images',
        message: `Loading images (0/${new Set(imageAssetIds).size})…`,
      });
      imageHandle = await ensureImageAssetsLoaded(options.workspaceId, imageAssetIds, {
        signal,
        onProgress: (settled, total) =>
          onProgress?.({
            phase: 'images',
            message: `Loading images (${settled}/${total})…`,
            current: settled,
            total,
          }),
      });
      throwIfAborted(signal);

      if (imageHandle.failedAssetIds.length > 0 && !options.allowPlaceholders) {
        throw new ExportError(
          'IMAGE_LOAD_FAILED',
          `${imageHandle.failedAssetIds.length} image${
            imageHandle.failedAssetIds.length === 1 ? '' : 's'
          } could not be loaded for export.`,
          imageHandle.failedAssetIds,
        );
      }
    }

    onProgress?.({ phase: 'rendering', message: 'Rendering full board…' });
    container = document.createElement('div');
    container.style.position = 'fixed';
    container.style.left = '-100000px';
    container.style.top = '-100000px';
    container.style.pointerEvents = 'none';
    document.body.appendChild(container);

    stage = new Konva.Stage({
      container,
      width: safePlan.outputWidth,
      height: safePlan.outputHeight,
    });

    const scale = safePlan.effectivePixelRatio;
    const bgLayer = new Konva.Layer({ listening: false, scaleX: scale, scaleY: scale });
    if (options.background === 'white') {
      bgLayer.add(
        new Konva.Rect({
          x: 0,
          y: 0,
          width: computed.width,
          height: computed.height,
          fill: '#FFFFFF',
          listening: false,
          perfectDrawEnabled: false,
        }),
      );
    }
    if (options.includeGrid) {
      const gridShape = createExportDotGridShape(computed.bounds);
      gridShape.x(-computed.bounds.minX);
      gridShape.y(-computed.bounds.minY);
      bgLayer.add(gridShape);
    }
    stage.add(bgLayer);

    const contentLayer = new Konva.Layer({
      listening: false,
      scaleX: scale,
      scaleY: scale,
      x: -computed.bounds.minX * scale,
      y: -computed.bounds.minY * scale,
    });
    await populateContentLayer(
      contentLayer,
      snapshot.objects,
      imageHandle?.images ?? new Map(),
      computed.markers,
      signal,
    );
    stage.add(contentLayer);
    stage.draw();
    throwIfAborted(signal);

    onProgress?.({ phase: 'encoding', message: 'Encoding PNG image…' });
    await yieldToMain();
    outputCanvas = stage.toCanvas({ pixelRatio: 1 });
    throwIfAborted(signal);

    const blob = await canvasToPngBlob(outputCanvas);
    throwIfAborted(signal);

    const filename = sanitizeExportFilename(options.boardTitle, 'png');
    triggerBlobDownload(blob, filename);
    onProgress?.({ phase: 'done', message: `Exported ${filename}` });

    return {
      filename,
      mimeType: 'image/png',
      byteSize: blob.size,
      width: outputCanvas.width || safePlan.outputWidth,
      height: outputCanvas.height || safePlan.outputHeight,
      effectivePixelRatio: safePlan.effectivePixelRatio,
      wasClamped: safePlan.wasClamped,
      placeholderCount: imageHandle?.failedAssetIds.length ?? 0,
    };
  } catch (err) {
    if (err instanceof ExportError) throw err;
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ExportError('EXPORT_CANCELLED', 'Export cancelled.');
    }
    throw new ExportError(
      'CANVAS_ERROR',
      err instanceof Error ? err.message : 'Unable to export board as PNG.',
    );
  } finally {
    releaseCanvasBuffer(outputCanvas);
    stage?.destroy();
    container?.remove();
    imageHandle?.release();
  }
}

export async function exportBoardToPdf(options: PdfExportOptions): Promise<ExportResult> {
  const { signal, onProgress } = options;
  onProgress?.({ phase: 'preparing', message: 'Preparing PDF layout…' });
  throwIfAborted(signal);

  const snapshot = captureExportSnapshot(options.objects, options.comments);
  const computed = computeExportBounds(
    snapshot.objects,
    snapshot.comments,
    options.includeCommentMarkers,
  );
  if (!computed) {
    throw new ExportError('EMPTY_BOARD', 'Add at least one object to this board before exporting.');
  }

  const plan = computePdfTileGrid(computed, options.pageSize, options.orientation, options.layout);
  const imageAssetIds = snapshot.objects
    .filter((o) => o.type === 'IMAGE')
    .map((o) => (o.props as ImageProps).assetId);

  let imageHandle: Awaited<ReturnType<typeof ensureImageAssetsLoaded>> | null = null;
  let container: HTMLDivElement | null = null;
  let stage: Konva.Stage | null = null;
  let tileCanvas: HTMLCanvasElement | null = null;

  try {
    try {
      await document.fonts?.ready;
    } catch {
      // Ignore environments without FontFaceSet.
    }
    throwIfAborted(signal);

    if (imageAssetIds.length > 0) {
      onProgress?.({
        phase: 'images',
        message: `Loading images (0/${new Set(imageAssetIds).size})…`,
      });
      imageHandle = await ensureImageAssetsLoaded(options.workspaceId, imageAssetIds, {
        signal,
        onProgress: (settled, total) =>
          onProgress?.({
            phase: 'images',
            message: `Loading images (${settled}/${total})…`,
            current: settled,
            total,
          }),
      });
      throwIfAborted(signal);

      if (imageHandle.failedAssetIds.length > 0 && !options.allowPlaceholders) {
        throw new ExportError(
          'IMAGE_LOAD_FAILED',
          `${imageHandle.failedAssetIds.length} image${
            imageHandle.failedAssetIds.length === 1 ? '' : 's'
          } could not be loaded for export.`,
          imageHandle.failedAssetIds,
        );
      }
    }

    // Dynamically import jsPDF so it stays in its own lazy chunk (0 kB initial bundle impact).
    const { jsPDF } = await import('jspdf');
    throwIfAborted(signal);

    const pdf = new jsPDF({
      orientation: options.orientation,
      unit: 'mm',
      format: options.pageSize,
      compress: true,
    });

    container = document.createElement('div');
    container.style.position = 'fixed';
    container.style.left = '-100000px';
    container.style.top = '-100000px';
    container.style.pointerEvents = 'none';
    document.body.appendChild(container);

    // Build ONE reusable detached stage sized strictly to the bounded tile output pixels
    // so neither Konva's internal layer canvases nor the tile canvas ever exceed browser caps.
    const targetTilePxW = Math.round(plan.printableW * 7.5);
    const totalPages = plan.tiles.length;

    const firstTile = plan.tiles[0]!;
    const firstTileW = Math.max(1, Math.ceil(firstTile.worldRect.maxX - firstTile.worldRect.minX));
    const firstTileH = Math.max(1, Math.ceil(firstTile.worldRect.maxY - firstTile.worldRect.minY));
    const firstPlan = computeSafePixelRatio(
      firstTileW,
      firstTileH,
      Math.max(0.5, Math.min(2.5, targetTilePxW / firstTileW)),
    );

    stage = new Konva.Stage({
      container,
      width: firstPlan.outputWidth,
      height: firstPlan.outputHeight,
    });

    const bgLayer = new Konva.Layer({ listening: false });
    stage.add(bgLayer);

    const contentLayer = new Konva.Layer({ listening: false });
    await populateContentLayer(
      contentLayer,
      snapshot.objects,
      imageHandle?.images ?? new Map(),
      computed.markers,
      signal,
    );
    stage.add(contentLayer);

    for (let i = 0; i < totalPages; i += 1) {
      throwIfAborted(signal);
      const tile = plan.tiles[i]!;
      const tileW = Math.max(1, Math.ceil(tile.worldRect.maxX - tile.worldRect.minX));
      const tileH = Math.max(1, Math.ceil(tile.worldRect.maxY - tile.worldRect.minY));
      const desiredRatio = Math.max(0.5, Math.min(2.5, targetTilePxW / tileW));
      const safe = computeSafePixelRatio(tileW, tileH, desiredRatio);
      const scale = safe.effectivePixelRatio;

      onProgress?.({
        phase: 'rendering',
        message: `Rendering page ${i + 1} of ${totalPages}…`,
        current: i + 1,
        total: totalPages,
      });

      stage.width(safe.outputWidth);
      stage.height(safe.outputHeight);

      bgLayer.scale({ x: scale, y: scale });
      bgLayer.destroyChildren();
      bgLayer.add(
        new Konva.Rect({
          x: 0,
          y: 0,
          width: tileW,
          height: tileH,
          fill: '#FFFFFF',
          listening: false,
          perfectDrawEnabled: false,
        }),
      );
      if (options.includeGrid) {
        const grid = createExportDotGridShape(tile.worldRect);
        grid.x(-tile.worldRect.minX);
        grid.y(-tile.worldRect.minY);
        bgLayer.add(grid);
      }

      contentLayer.scale({ x: scale, y: scale });
      contentLayer.position({
        x: -tile.worldRect.minX * scale,
        y: -tile.worldRect.minY * scale,
      });
      stage.draw();

      tileCanvas = stage.toCanvas({ pixelRatio: 1 });
      const blob = await canvasToPngBlob(tileCanvas);
      const pngBytes = new Uint8Array(await blob.arrayBuffer());
      releaseCanvasBuffer(tileCanvas);
      tileCanvas = null;

      throwIfAborted(signal);

      if (i > 0) pdf.addPage(options.pageSize, options.orientation);
      pdf.addImage(
        pngBytes,
        'PNG',
        tile.offsetXmm,
        tile.offsetYmm,
        tile.drawWidthMm,
        tile.drawHeightMm,
      );

      await yieldToMain();
    }

    onProgress?.({ phase: 'encoding', message: 'Finalizing PDF document…' });
    const pdfBlob = pdf.output('blob');
    const filename = sanitizeExportFilename(options.boardTitle, 'pdf');
    triggerBlobDownload(pdfBlob, filename);
    onProgress?.({ phase: 'done', message: `Exported ${filename}` });

    return {
      filename,
      mimeType: 'application/pdf',
      byteSize: pdfBlob.size,
      pageCount: totalPages,
      placeholderCount: imageHandle?.failedAssetIds.length ?? 0,
    };
  } catch (err) {
    if (err instanceof ExportError) throw err;
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ExportError('EXPORT_CANCELLED', 'Export cancelled.');
    }
    throw new ExportError(
      'PDF_ERROR',
      err instanceof Error ? err.message : 'Unable to export board as PDF.',
    );
  } finally {
    releaseCanvasBuffer(tileCanvas);
    stage?.destroy();
    container?.remove();
    imageHandle?.release();
  }
}
