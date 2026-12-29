import type { CanvasObjectDTO, CanvasViewport } from '@synclayer/shared';
import { computeSceneBounds, getObjectBounds, type WorldRect } from './geometry';

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 4;
export const DEFAULT_VIEWPORT: CanvasViewport = { x: 0, y: 0, scale: 1 };

export function clampScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale));
}

export function zoomAroundPoint(
  viewport: CanvasViewport,
  anchorScreenX: number,
  anchorScreenY: number,
  nextScaleRaw: number,
): CanvasViewport {
  const nextScale = clampScale(nextScaleRaw);
  const worldX = (anchorScreenX - viewport.x) / viewport.scale;
  const worldY = (anchorScreenY - viewport.y) / viewport.scale;
  return {
    x: anchorScreenX - worldX * nextScale,
    y: anchorScreenY - worldY * nextScale,
    scale: nextScale,
  };
}

export function fitViewportToObjects(
  objects: readonly CanvasObjectDTO[],
  stageWidth: number,
  stageHeight: number,
  padding = 64,
): CanvasViewport {
  if (stageWidth <= 0 || stageHeight <= 0) return DEFAULT_VIEWPORT;
  const bounds = computeSceneBounds(objects);
  if (!bounds) {
    return { x: stageWidth / 2 - 420, y: stageHeight / 2 - 260, scale: 1 };
  }

  const contentW = Math.max(bounds.maxX - bounds.minX, 1);
  const contentH = Math.max(bounds.maxY - bounds.minY, 1);
  const availW = Math.max(stageWidth - padding * 2, 100);
  const availH = Math.max(stageHeight - padding * 2, 100);

  const scale = clampScale(Math.min(availW / contentW, availH / contentH, 1.25));
  const centerX = (bounds.minX + bounds.maxX) / 2;
  const centerY = (bounds.minY + bounds.maxY) / 2;

  return {
    x: stageWidth / 2 - centerX * scale,
    y: stageHeight / 2 - centerY * scale,
    scale,
  };
}

export function getVisibleWorldRect(
  viewport: CanvasViewport,
  stageWidth: number,
  stageHeight: number,
  marginPx = 120,
): WorldRect {
  return {
    minX: (-viewport.x - marginPx) / viewport.scale,
    minY: (-viewport.y - marginPx) / viewport.scale,
    maxX: (stageWidth - viewport.x + marginPx) / viewport.scale,
    maxY: (stageHeight - viewport.y + marginPx) / viewport.scale,
  };
}

export function isObjectInViewport(obj: CanvasObjectDTO, visible: WorldRect): boolean {
  const b = getObjectBounds(obj);
  return !(
    b.maxX < visible.minX ||
    b.minX > visible.maxX ||
    b.maxY < visible.minY ||
    b.minY > visible.maxY
  );
}

function viewportStorageKey(documentId: string): string {
  return `sl_viewport_${documentId}`;
}

export function loadLocalViewport(documentId: string): CanvasViewport | null {
  try {
    const raw = localStorage.getItem(viewportStorageKey(documentId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CanvasViewport>;
    if (
      typeof parsed.x === 'number' &&
      Number.isFinite(parsed.x) &&
      typeof parsed.y === 'number' &&
      Number.isFinite(parsed.y) &&
      typeof parsed.scale === 'number' &&
      Number.isFinite(parsed.scale)
    ) {
      return { x: parsed.x, y: parsed.y, scale: clampScale(parsed.scale) };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveLocalViewport(documentId: string, viewport: CanvasViewport): void {
  try {
    localStorage.setItem(
      viewportStorageKey(documentId),
      JSON.stringify({
        x: Math.round(viewport.x * 100) / 100,
        y: Math.round(viewport.y * 100) / 100,
        scale: Math.round(clampScale(viewport.scale) * 1000) / 1000,
      }),
    );
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}
