import {
  SYNC_LIMITS,
  type CanvasObjectDTO,
  type CanvasViewport,
  type ConnectorProps,
  type FreehandProps,
} from '@synclayer/shared';

export interface WorldRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export function screenToWorld(point: Point2D, viewport: CanvasViewport): Point2D {
  return {
    x: (point.x - viewport.x) / viewport.scale,
    y: (point.y - viewport.y) / viewport.scale,
  };
}

export function worldToScreen(point: Point2D, viewport: CanvasViewport): Point2D {
  return {
    x: point.x * viewport.scale + viewport.x,
    y: point.y * viewport.scale + viewport.y,
  };
}

export function createNormalizedBox(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): { x: number; y: number; width: number; height: number } {
  const x = Math.min(x1, x2);
  const y = Math.min(y1, y2);
  return {
    x,
    y,
    width: Math.abs(x2 - x1),
    height: Math.abs(y2 - y1),
  };
}

export function constrainSquareRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): { x: number; y: number; width: number; height: number } {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const size = Math.max(Math.abs(dx), Math.abs(dy));
  const sx = dx < 0 ? x1 - size : x1;
  const sy = dy < 0 ? y1 - size : y1;
  return { x: sx, y: sy, width: size, height: size };
}

export function constrainLineEndpoint(x1: number, y1: number, x2: number, y2: number): Point2D {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const dist = Math.hypot(dx, dy);
  if (dist < 1) return { x: x2, y: y2 };
  const angle = Math.atan2(dy, dx);
  const snapped = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
  return {
    x: x1 + Math.cos(snapped) * dist,
    y: y1 + Math.sin(snapped) * dist,
  };
}

export function rectsIntersect(a: WorldRect, b: WorldRect): boolean {
  return !(a.maxX < b.minX || a.minX > b.maxX || a.maxY < b.minY || a.minY > b.maxY);
}

/**
 * Computes an axis-aligned world bounding box for any CanvasObject using the locked
 * SyncLayer coordinate convention:
 * - RECT / CIRCLE / TEXT / STICKY: (x, y) is the top-left corner with (width, height).
 * - FREEHAND / LINE / ARROW: (x, y) is the world translation offset added to `props.points`.
 */
export function getObjectBounds(obj: CanvasObjectDTO): WorldRect {
  if (obj.type === 'FREEHAND' || obj.type === 'LINE' || obj.type === 'ARROW') {
    const props = obj.props as FreehandProps | ConnectorProps;
    const pts = props.points;
    if (!Array.isArray(pts) || pts.length < 2) {
      return { minX: obj.x, minY: obj.y, maxX: obj.x + obj.width, maxY: obj.y + obj.height };
    }
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < pts.length - 1; i += 2) {
      const px = (pts[i] ?? 0) + obj.x;
      const py = (pts[i + 1] ?? 0) + obj.y;
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
    const pad = Math.max(props.strokeWidth ?? 2, 4);
    return {
      minX: minX - pad,
      minY: minY - pad,
      maxX: maxX + pad,
      maxY: maxY + pad,
    };
  }

  return {
    minX: obj.x,
    minY: obj.y,
    maxX: obj.x + Math.max(obj.width, 0),
    maxY: obj.y + Math.max(obj.height, 0),
  };
}

export function computeSceneBounds(objects: readonly CanvasObjectDTO[]): WorldRect | null {
  if (objects.length === 0) return null;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const obj of objects) {
    const b = getObjectBounds(obj);
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
  return { minX, minY, maxX, maxY };
}

export function pointToSegmentDistance(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function rdpStep(pts: Point2D[], epsilon: number): Point2D[] {
  if (pts.length <= 2) return pts;
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  let maxDist = 0;
  let index = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i]!;
    const d = pointToSegmentDistance(p.x, p.y, first.x, first.y, last.x, last.y);
    if (d > maxDist) {
      maxDist = d;
      index = i;
    }
  }
  if (maxDist > epsilon) {
    const left = rdpStep(pts.slice(0, index + 1), epsilon);
    const right = rdpStep(pts.slice(index), epsilon);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

/**
 * Simplifies flattened [x1, y1, ...] freehand stroke points via Ramer–Douglas–Peucker
 * and enforces SYNC_LIMITS.MAX_FREEHAND_POINTS.
 */
export function simplifyPointsRDP(flatPoints: readonly number[], epsilon = 1.2): number[] {
  const pts: Point2D[] = [];
  for (let i = 0; i < flatPoints.length - 1; i += 2) {
    pts.push({ x: flatPoints[i] ?? 0, y: flatPoints[i + 1] ?? 0 });
  }
  if (pts.length <= 2) {
    return flatPoints.map((n) => Math.round(n * 10) / 10);
  }
  let simplified = rdpStep(pts, epsilon);
  if (simplified.length > SYNC_LIMITS.MAX_FREEHAND_POINTS) {
    const step = Math.ceil(simplified.length / SYNC_LIMITS.MAX_FREEHAND_POINTS);
    simplified = simplified.filter((_, idx) => idx % step === 0 || idx === simplified.length - 1);
  }
  const out: number[] = [];
  for (const p of simplified) {
    out.push(Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10);
  }
  return out;
}

/**
 * Fast hit test for the object eraser sweep across all 7 CanvasObject types.
 */
export function isObjectHitByPoint(
  obj: CanvasObjectDTO,
  wx: number,
  wy: number,
  tolerance = 10,
): boolean {
  const b = getObjectBounds(obj);
  if (
    wx < b.minX - tolerance ||
    wx > b.maxX + tolerance ||
    wy < b.minY - tolerance ||
    wy > b.maxY + tolerance
  ) {
    return false;
  }

  if (obj.type === 'FREEHAND' || obj.type === 'LINE' || obj.type === 'ARROW') {
    const props = obj.props as FreehandProps | ConnectorProps;
    const pts = props.points;
    const hitTol = Math.max(tolerance, (props.strokeWidth ?? 2) / 2 + 4);
    for (let i = 0; i < pts.length - 3; i += 2) {
      const d = pointToSegmentDistance(
        wx,
        wy,
        (pts[i] ?? 0) + obj.x,
        (pts[i + 1] ?? 0) + obj.y,
        (pts[i + 2] ?? 0) + obj.x,
        (pts[i + 3] ?? 0) + obj.y,
      );
      if (d <= hitTol) return true;
    }
    return false;
  }

  return true;
}

export function scaleFlatPoints(points: readonly number[], scaleX: number, scaleY: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < points.length - 1; i += 2) {
    out.push(
      Math.round((points[i] ?? 0) * scaleX * 10) / 10,
      Math.round((points[i + 1] ?? 0) * scaleY * 10) / 10,
    );
  }
  return out;
}
