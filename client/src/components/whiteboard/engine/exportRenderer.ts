import type {
  BoardCommentDTO,
  CanvasObjectDTO,
  ConnectorProps,
  FreehandProps,
  ImageProps,
  ShapeProps,
  StickyProps,
  TextProps,
} from '@synclayer/shared';
import Konva from 'konva';
import { getObjectBounds, type WorldRect } from './geometry';

const BASE_GRID_SPACING = 28;

/**
 * Pure imperative Konva node builder mirroring `CanvasObjectNode.tsx` styles for
 * detached offscreen export rendering (zero React state, zero listening, zero hit-graphs).
 */
export function createExportNodeForObject(
  object: CanvasObjectDTO,
  loadedImages: ReadonlyMap<string, HTMLImageElement>,
): Konva.Shape | Konva.Group | null {
  const base = {
    x: object.x,
    y: object.y,
    rotation: object.rotation,
    listening: false,
    perfectDrawEnabled: false,
  };

  if (object.type === 'RECT') {
    const p = object.props as ShapeProps;
    return new Konva.Rect({
      ...base,
      width: object.width,
      height: object.height,
      cornerRadius: p.cornerRadius ?? 0,
      fill: p.fill === 'transparent' ? undefined : p.fill,
      stroke: p.stroke,
      strokeWidth: p.strokeWidth,
      opacity: p.opacity ?? 1,
    });
  }

  if (object.type === 'CIRCLE') {
    const p = object.props as ShapeProps;
    const grp = new Konva.Group({ x: object.x, y: object.y, rotation: object.rotation, listening: false });
    grp.add(
      new Konva.Ellipse({
        x: object.width / 2,
        y: object.height / 2,
        radiusX: Math.max(object.width / 2, 1),
        radiusY: Math.max(object.height / 2, 1),
        fill: p.fill === 'transparent' ? undefined : p.fill,
        stroke: p.stroke,
        strokeWidth: p.strokeWidth,
        opacity: p.opacity ?? 1,
        listening: false,
        perfectDrawEnabled: false,
      }),
    );
    return grp;
  }

  if (object.type === 'FREEHAND') {
    const p = object.props as FreehandProps;
    return new Konva.Line({
      ...base,
      points: p.points.slice(),
      stroke: p.stroke,
      strokeWidth: p.strokeWidth,
      opacity: p.opacity ?? 1,
      tension: 0.45,
      lineCap: 'round',
      lineJoin: 'round',
    });
  }

  if (object.type === 'LINE') {
    const p = object.props as ConnectorProps;
    return new Konva.Line({
      ...base,
      points: p.points.slice(),
      stroke: p.stroke,
      strokeWidth: p.strokeWidth,
      lineCap: 'round',
      lineJoin: 'round',
    });
  }

  if (object.type === 'ARROW') {
    const p = object.props as ConnectorProps;
    return new Konva.Arrow({
      ...base,
      points: p.points.slice(),
      stroke: p.stroke,
      fill: p.stroke,
      strokeWidth: p.strokeWidth,
      pointerLength: p.pointerLength ?? 10,
      pointerWidth: p.pointerWidth ?? 8,
      lineCap: 'round',
      lineJoin: 'round',
    });
  }

  if (object.type === 'TEXT') {
    const p = object.props as TextProps;
    return new Konva.Text({
      ...base,
      width: Math.max(object.width, 40),
      text: p.text,
      fill: p.fill,
      fontSize: p.fontSize,
      fontFamily: p.fontFamily ?? 'Plus Jakarta Sans, Inter, sans-serif',
      fontStyle: 'bold',
      align: p.align ?? 'left',
      lineHeight: 1.25,
    });
  }

  if (object.type === 'STICKY') {
    const p = object.props as StickyProps;
    const width = Math.max(object.width, 60);
    const height = Math.max(object.height, 60);
    const grp = new Konva.Group({ x: object.x, y: object.y, rotation: object.rotation, listening: false });
    grp.add(
      new Konva.Rect({
        width,
        height,
        cornerRadius: 14,
        fill: p.fill,
        stroke: 'rgba(17, 24, 55, 0.08)',
        strokeWidth: 1.5,
        shadowColor: 'rgba(17, 24, 55, 0.08)',
        shadowBlur: 14,
        shadowOffset: { x: 0, y: 6 },
        listening: false,
        perfectDrawEnabled: false,
      }),
    );
    grp.add(
      new Konva.Text({
        x: 14,
        y: 14,
        width: Math.max(width - 28, 24),
        height: Math.max(height - 28, 24),
        text: p.text,
        fill: p.textColor,
        fontSize: p.fontSize,
        fontFamily: 'Plus Jakarta Sans, Inter, sans-serif',
        fontStyle: '600',
        wrap: 'word',
        lineHeight: 1.38,
        listening: false,
        perfectDrawEnabled: false,
      }),
    );
    return grp;
  }

  if (object.type === 'IMAGE') {
    const p = object.props as ImageProps;
    const width = Math.max(object.width, 24);
    const height = Math.max(object.height, 24);
    const img = loadedImages.get(p.assetId);
    if (img) {
      return new Konva.Image({
        ...base,
        image: img,
        width,
        height,
        opacity: p.opacity ?? 1,
        cornerRadius: 8,
      });
    }

    // Explicit placeholder (used only when caller enables `allowPlaceholders`).
    const grp = new Konva.Group({ x: object.x, y: object.y, rotation: object.rotation, listening: false });
    grp.add(
      new Konva.Rect({
        width,
        height,
        cornerRadius: 10,
        fill: '#FFF1F2',
        stroke: '#FECDD3',
        strokeWidth: 1.5,
        listening: false,
        perfectDrawEnabled: false,
      }),
    );
    grp.add(
      new Konva.Text({
        x: 10,
        y: height / 2 - 14,
        width: Math.max(width - 20, 20),
        text: p.alt ? `Image unavailable: ${p.alt}` : 'Image unavailable',
        fill: '#BE123C',
        fontSize: 12,
        fontFamily: 'Plus Jakarta Sans, Inter, sans-serif',
        fontStyle: '600',
        align: 'center',
        wrap: 'word',
        listening: false,
        perfectDrawEnabled: false,
      }),
    );
    return grp;
  }

  return null;
}

export function createExportDotGridShape(worldRect: WorldRect): Konva.Shape {
  return new Konva.Shape({
    listening: false,
    perfectDrawEnabled: false,
    sceneFunc: (ctx) => {
      const startX = Math.floor(worldRect.minX / BASE_GRID_SPACING) * BASE_GRID_SPACING;
      const startY = Math.floor(worldRect.minY / BASE_GRID_SPACING) * BASE_GRID_SPACING;
      const radius = 1.1;
      ctx.fillStyle = 'rgba(139, 92, 246, 0.22)';
      ctx.beginPath();
      for (let gx = startX; gx <= worldRect.maxX; gx += BASE_GRID_SPACING) {
        for (let gy = startY; gy <= worldRect.maxY; gy += BASE_GRID_SPACING) {
          ctx.moveTo(gx + radius, gy);
          ctx.arc(gx, gy, radius, 0, Math.PI * 2);
        }
      }
      ctx.fill();
    },
  });
}

export interface CommentMarkerPosition {
  id: string;
  label: string;
  x: number;
  y: number;
  isObjectLinked: boolean;
}

export function resolveOpenCommentMarkers(
  comments: readonly BoardCommentDTO[],
  objectsById: ReadonlyMap<string, CanvasObjectDTO>,
): CommentMarkerPosition[] {
  const markers: CommentMarkerPosition[] = [];
  let index = 1;
  for (const comment of comments) {
    if (comment.parentId !== null || comment.resolvedAt !== null) continue;
    if (comment.objectId) {
      const obj = objectsById.get(comment.objectId);
      if (!obj || obj.deletedAt !== null) continue;
      const b = getObjectBounds(obj);
      markers.push({
        id: comment.id,
        label: String(index++),
        x: b.maxX,
        y: b.minY,
        isObjectLinked: true,
      });
      continue;
    }
    if (comment.anchorX !== null && comment.anchorY !== null) {
      markers.push({
        id: comment.id,
        label: String(index++),
        x: comment.anchorX,
        y: comment.anchorY,
        isObjectLinked: false,
      });
    }
  }
  return markers;
}

export function createExportCommentMarkerGroup(marker: CommentMarkerPosition): Konva.Group {
  const grp = new Konva.Group({ x: marker.x, y: marker.y, listening: false });
  grp.add(
    new Konva.Circle({
      radius: 12,
      fill: marker.isObjectLinked ? '#7C3AED' : '#DB2777',
      stroke: '#FFFFFF',
      strokeWidth: 2,
      listening: false,
      perfectDrawEnabled: false,
    }),
  );
  grp.add(
    new Konva.Text({
      x: -12,
      y: -6,
      width: 24,
      text: marker.label,
      fill: '#FFFFFF',
      fontSize: 11,
      fontFamily: 'Plus Jakarta Sans, Inter, sans-serif',
      fontStyle: 'bold',
      align: 'center',
      listening: false,
      perfectDrawEnabled: false,
    }),
  );
  return grp;
}
