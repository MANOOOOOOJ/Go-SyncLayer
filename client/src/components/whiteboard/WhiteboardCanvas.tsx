import {
  SYNC_LIMITS,
  type CanvasObjectDTO,
  type CanvasOp,
  type CanvasViewport,
  type StrokePreviewPayload,
  type TransformPreviewItem,
  type TransformPreviewPayload,
} from '@synclayer/shared';
import type Konva from 'konva';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Layer, Stage } from 'react-konva';
import { ActivePreviewLayer } from './ActivePreviewLayer';
import { CanvasObjectNode } from './CanvasObjectNode';
import { CanvasTransformer } from './CanvasTransformer';
import { DotGridLayer } from './DotGridLayer';
import { RemoteCursorsOverlay } from './RemoteCursorsOverlay';
import { RemotePreviewsLayer } from './RemotePreviewsLayer';
import type { EphemeralStore } from './engine/ephemeralStore';
import {
  constrainLineEndpoint,
  constrainSquareRect,
  createNormalizedBox,
  getObjectBounds,
  isObjectHitByPoint,
  rectsIntersect,
  screenToWorld,
  simplifyPointsRDP,
} from './engine/geometry';
import {
  expandSelectionWithGroups,
  toggleSelectionWithGroups,
} from './engine/grouping';
import { createThrottledEmitter } from './engine/throttle';
import type { ActivePreview, StylePrefs, ToolType } from './engine/types';
import {
  getVisibleWorldRect,
  isObjectInViewport,
  zoomAroundPoint,
} from './engine/viewport';

interface WhiteboardCanvasProps {
  workspaceId: string;
  documentId: string;
  objects: readonly CanvasObjectDTO[];
  objectsById: Record<string, CanvasObjectDTO>;
  nextZIndex: number;
  viewport: CanvasViewport;
  stageWidth: number;
  stageHeight: number;
  gridEnabled: boolean;
  canWrite: boolean;
  activeTool: ToolType;
  spacePanActive: boolean;
  stylePrefs: StylePrefs;
  selectedIds: readonly string[];
  editingTextId: string | null;
  onSelectIds: (ids: string[]) => void;
  onDispatchOps: (ops: CanvasOp[]) => void;
  onStartTextEdit: (objectId: string) => void;
  onAfterPlaceShape: () => void;
  onViewportChange: (next: CanvasViewport, commit: boolean) => void;
  ephemeralStore?: EphemeralStore | null;
  onEmitCursor?: (payload: { x: number; y: number; tool: string; isDrawing: boolean }) => void;
  onEmitStrokePreview?: (payload: Omit<StrokePreviewPayload, 'documentId'>) => void;
  onEmitTransformPreview?: (payload: Omit<TransformPreviewPayload, 'documentId'>) => void;
}

interface PinchState {
  lastDistance: number;
  lastMidX: number;
  lastMidY: number;
}

interface DrawSession {
  tool: ToolType;
  strokeId: string;
  startWorldX: number;
  startWorldY: number;
  freehandPoints: number[];
  eraserHitIds: Set<string>;
}

interface GroupDragSession {
  draggedId: string;
  originX: number;
  originY: number;
  siblings: Array<{ id: string; startX: number; startY: number }>;
}

function getTouchDistance(t1: Touch, t2: Touch): number {
  return Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
}

function makeUuid(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        const v = c === 'x' ? r : (r & 0x3) | 0x8;
        return v.toString(16);
      });
}

function toSafePreviewPoints(points: number[]): number[] {
  const maxCoords = SYNC_LIMITS.MAX_FREEHAND_POINTS * 2;
  let candidate = points;
  if (candidate.length > maxCoords) {
    candidate = simplifyPointsRDP(candidate, 1.8);
  }
  if (candidate.length > maxCoords) {
    candidate = candidate.slice(candidate.length - maxCoords);
  }
  const evenLen = candidate.length - (candidate.length % 2);
  return candidate.slice(0, evenLen).map((n) => Math.round(n * 10) / 10);
}

export function WhiteboardCanvas({
  workspaceId,
  documentId,
  objects,
  objectsById,
  nextZIndex,
  viewport,
  stageWidth,
  stageHeight,
  gridEnabled,
  canWrite,
  activeTool,
  spacePanActive,
  stylePrefs,
  selectedIds,
  editingTextId,
  onSelectIds,
  onDispatchOps,
  onStartTextEdit,
  onAfterPlaceShape,
  onViewportChange,
  ephemeralStore = null,
  onEmitCursor,
  onEmitStrokePreview,
  onEmitTransformPreview,
}: WhiteboardCanvasProps) {
  const stageRef = useRef<Konva.Stage | null>(null);
  const nodesMapRef = useRef<Map<string, Konva.Node>>(new Map());
  const objectsByIdRef = useRef<Record<string, CanvasObjectDTO>>(objectsById);
  objectsByIdRef.current = objectsById;
  const selectedIdsRef = useRef<readonly string[]>(selectedIds);
  selectedIdsRef.current = selectedIds;

  const rafRef = useRef<number | null>(null);
  const previewRafRef = useRef<number | null>(null);
  const pinchRef = useRef<PinchState | null>(null);
  const drawSessionRef = useRef<DrawSession | null>(null);
  const groupDragRef = useRef<GroupDragSession | null>(null);
  const latestPreviewRef = useRef<ActivePreview | null>(null);
  const latestViewportRef = useRef<CanvasViewport>(viewport);
  latestViewportRef.current = viewport;

  const strokeSeqRef = useRef(0);
  const transformSeqRef = useRef(0);
  const activeStrokeMetaRef = useRef<{
    strokeId: string;
    tool: 'FREEHAND' | 'RECT' | 'CIRCLE' | 'LINE' | 'ARROW';
    stroke: string;
    strokeWidth: number;
  } | null>(null);
  const hasActiveTransformRef = useRef(false);

  const onEmitCursorRef = useRef(onEmitCursor);
  onEmitCursorRef.current = onEmitCursor;
  const onEmitStrokeRef = useRef(onEmitStrokePreview);
  onEmitStrokeRef.current = onEmitStrokePreview;
  const onEmitTransformRef = useRef(onEmitTransformPreview);
  onEmitTransformRef.current = onEmitTransformPreview;

  const cursorThrottle = useMemo(
    () =>
      createThrottledEmitter<{ x: number; y: number; tool: string; isDrawing: boolean }>(
        (payload) => onEmitCursorRef.current?.(payload),
        SYNC_LIMITS.CURSOR_THROTTLE_MS,
      ),
    [],
  );
  const strokeThrottle = useMemo(
    () =>
      createThrottledEmitter<Omit<StrokePreviewPayload, 'documentId'>>(
        (payload) => onEmitStrokeRef.current?.(payload),
        SYNC_LIMITS.STROKE_PREVIEW_THROTTLE_MS,
      ),
    [],
  );
  const transformThrottle = useMemo(
    () =>
      createThrottledEmitter<Omit<TransformPreviewPayload, 'documentId'>>(
        (payload) => onEmitTransformRef.current?.(payload),
        SYNC_LIMITS.DRAG_PREVIEW_THROTTLE_MS,
      ),
    [],
  );

  const cancelActivePreviews = useCallback(() => {
    strokeThrottle.cancel();
    transformThrottle.cancel();
    if (activeStrokeMetaRef.current) {
      const meta = activeStrokeMetaRef.current;
      activeStrokeMetaRef.current = null;
      onEmitStrokeRef.current?.({
        strokeId: meta.strokeId,
        phase: 'cancel',
        seq: ++strokeSeqRef.current,
        tool: meta.tool,
        points: [],
        stroke: meta.stroke,
        strokeWidth: meta.strokeWidth,
      });
    }
    if (hasActiveTransformRef.current) {
      hasActiveTransformRef.current = false;
      onEmitTransformRef.current?.({
        phase: 'cancel',
        seq: ++transformSeqRef.current,
        items: [],
      });
    }
  }, [strokeThrottle, transformThrottle]);

  const [preview, setPreview] = useState<ActivePreview | null>(null);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      if (previewRafRef.current !== null) cancelAnimationFrame(previewRafRef.current);
      cursorThrottle.cancel();
      cancelActivePreviews();
    };
  }, [cursorThrottle, cancelActivePreviews, documentId]);

  useEffect(() => {
    if (!canWrite) {
      drawSessionRef.current = null;
      groupDragRef.current = null;
      latestPreviewRef.current = null;
      setPreview(null);
      cancelActivePreviews();
    }
  }, [canWrite, cancelActivePreviews]);

  // Allow Escape to cancel an active drawing preview cleanly without committing ghost shapes.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !drawSessionRef.current) return;
      drawSessionRef.current = null;
      latestPreviewRef.current = null;
      setPreview(null);
      cancelActivePreviews();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cancelActivePreviews]);

  const effectiveTool: ToolType = !canWrite || spacePanActive ? 'PAN' : activeTool;
  const stageDraggable = effectiveTool === 'PAN';
  const selectInteractive = canWrite && effectiveTool === 'SELECT';

  const registerNode = useCallback((id: string, node: Konva.Node | null) => {
    if (node) nodesMapRef.current.set(id, node);
    else nodesMapRef.current.delete(id);
  }, []);

  const handleSelectObject = useCallback(
    (id: string, additive: boolean) => {
      if (!selectInteractive) return;
      const map = objectsByIdRef.current;
      const current = selectedIdsRef.current;
      if (additive) {
        onSelectIds(toggleSelectionWithGroups(current, id, map));
        return;
      }
      // Keep multi-selection intact if clicking an already-selected member so user can drag the group.
      if (current.length > 1 && current.includes(id)) {
        return;
      }
      onSelectIds(expandSelectionWithGroups([id], map));
    },
    [selectInteractive, onSelectIds],
  );

  const buildDragPreviewItems = (drag: GroupDragSession, x: number, y: number): TransformPreviewItem[] => {
    const map = objectsByIdRef.current;
    const dx = x - drag.originX;
    const dy = y - drag.originY;
    const items: TransformPreviewItem[] = [];
    const primary = map[drag.draggedId];
    if (primary) {
      items.push({
        objectId: primary.id,
        x: Math.round(x * 10) / 10,
        y: Math.round(y * 10) / 10,
        ...(primary.width > 0 ? { width: primary.width } : {}),
        ...(primary.height > 0 ? { height: primary.height } : {}),
        rotation: primary.rotation,
      });
    }
    for (const sib of drag.siblings) {
      if (items.length >= SYNC_LIMITS.MAX_TRANSFORM_PREVIEW_ITEMS) break;
      const sibObj = map[sib.id];
      if (!sibObj) continue;
      items.push({
        objectId: sibObj.id,
        x: Math.round((sib.startX + dx) * 10) / 10,
        y: Math.round((sib.startY + dy) * 10) / 10,
        ...(sibObj.width > 0 ? { width: sibObj.width } : {}),
        ...(sibObj.height > 0 ? { height: sibObj.height } : {}),
        rotation: sibObj.rotation,
      });
    }
    return items;
  };

  // Live 60fps sibling shifting during group/multi-selection drag (zero React state churn).
  const handleDragStartNode = useCallback(
    (id: string, startX: number, startY: number) => {
      const activeSelection = expandSelectionWithGroups(
        selectedIdsRef.current.includes(id) ? selectedIdsRef.current : [id],
        objectsByIdRef.current,
      );
      const siblings: Array<{ id: string; startX: number; startY: number }> = [];
      for (const sid of activeSelection) {
        if (sid === id) continue;
        const node = nodesMapRef.current.get(sid);
        if (node) {
          siblings.push({ id: sid, startX: node.x(), startY: node.y() });
        }
      }
      const drag: GroupDragSession = { draggedId: id, originX: startX, originY: startY, siblings };
      groupDragRef.current = drag;

      if (onEmitTransformRef.current) {
        const items = buildDragPreviewItems(drag, startX, startY);
        if (items.length > 0) {
          hasActiveTransformRef.current = true;
          transformThrottle.flushImmediate({
            phase: 'start',
            seq: ++transformSeqRef.current,
            items,
          });
        }
      }
    },
    [transformThrottle],
  );

  const handleDragMoveNode = useCallback(
    (id: string, x: number, y: number) => {
      const drag = groupDragRef.current;
      if (!drag || drag.draggedId !== id) return;
      if (drag.siblings.length > 0) {
        const dx = x - drag.originX;
        const dy = y - drag.originY;
        for (const sib of drag.siblings) {
          const node = nodesMapRef.current.get(sib.id);
          if (node) {
            node.x(sib.startX + dx);
            node.y(sib.startY + dy);
          }
        }
      }
      if (onEmitTransformRef.current && hasActiveTransformRef.current) {
        const items = buildDragPreviewItems(drag, x, y);
        if (items.length > 0) {
          transformThrottle.schedule({
            phase: 'update',
            seq: ++transformSeqRef.current,
            items,
          });
        }
      }
    },
    [transformThrottle],
  );

  const handleDragEndNode = useCallback(
    (id: string, x: number, y: number) => {
      const drag = groupDragRef.current;
      groupDragRef.current = null;

      if (hasActiveTransformRef.current) {
        hasActiveTransformRef.current = false;
        transformThrottle.flushImmediate({
          phase: 'end',
          seq: ++transformSeqRef.current,
          items: [],
        });
      }

      const map = objectsByIdRef.current;
      const draggedObj = map[id];
      if (!draggedObj) return;

      const originX = drag && drag.draggedId === id ? drag.originX : draggedObj.x;
      const originY = drag && drag.draggedId === id ? drag.originY : draggedObj.y;
      const dx = Math.round((x - originX) * 10) / 10;
      const dy = Math.round((y - originY) * 10) / 10;
      if (Math.abs(dx) < 0.1 && Math.abs(dy) < 0.1) return;

      const ops: CanvasOp[] = [
        {
          kind: 'UPDATE',
          objectId: id,
          baseVersion: draggedObj.version,
          patch: {
            x: Math.round((draggedObj.x + dx) * 10) / 10,
            y: Math.round((draggedObj.y + dy) * 10) / 10,
          },
        },
      ];

      if (drag && drag.draggedId === id) {
        for (const sib of drag.siblings) {
          const sibObj = map[sib.id];
          if (!sibObj) continue;
          ops.push({
            kind: 'UPDATE',
            objectId: sib.id,
            baseVersion: sibObj.version,
            patch: {
              x: Math.round((sibObj.x + dx) * 10) / 10,
              y: Math.round((sibObj.y + dy) * 10) / 10,
            },
          });
        }
      }

      onDispatchOps(ops);
    },
    [onDispatchOps, transformThrottle],
  );

  const handleTransformPreview = useCallback(
    (phase: 'start' | 'update' | 'end', items: TransformPreviewItem[]) => {
      if (!onEmitTransformRef.current) return;
      if (phase === 'start') {
        hasActiveTransformRef.current = true;
        transformThrottle.flushImmediate({ phase: 'start', seq: ++transformSeqRef.current, items });
      } else if (phase === 'update' && hasActiveTransformRef.current) {
        transformThrottle.schedule({ phase: 'update', seq: ++transformSeqRef.current, items });
      } else if (phase === 'end' && hasActiveTransformRef.current) {
        hasActiveTransformRef.current = false;
        transformThrottle.flushImmediate({ phase: 'end', seq: ++transformSeqRef.current, items: [] });
      }
    },
    [transformThrottle],
  );

  const visibleObjects = useMemo(() => {
    if (stageWidth <= 0 || stageHeight <= 0) return [];
    const rect = getVisibleWorldRect(viewport, stageWidth, stageHeight, 160);
    const selectedSet = new Set(selectedIds);
    return objects.filter((obj) => selectedSet.has(obj.id) || isObjectInViewport(obj, rect));
  }, [objects, viewport, stageWidth, stageHeight, selectedIds]);

  const scheduleViewport = (next: CanvasViewport, commit: boolean) => {
    latestViewportRef.current = next;
    if (commit) {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      onViewportChange(next, true);
      return;
    }
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      onViewportChange(latestViewportRef.current, false);
    });
  };

  const schedulePreview = (next: ActivePreview | null, immediate = false) => {
    latestPreviewRef.current = next;
    if (immediate) {
      if (previewRafRef.current !== null) {
        cancelAnimationFrame(previewRafRef.current);
        previewRafRef.current = null;
      }
      setPreview(next);
      return;
    }
    if (previewRafRef.current !== null) return;
    previewRafRef.current = requestAnimationFrame(() => {
      previewRafRef.current = null;
      setPreview(latestPreviewRef.current);
    });
  };

  const getPointerWorld = () => {
    const stage = stageRef.current;
    const pointer = stage?.getPointerPosition();
    if (!pointer) return null;
    return screenToWorld(pointer, latestViewportRef.current);
  };

  const handlePointerDown = (e: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
    if ('touches' in e.evt && e.evt.touches.length >= 2) {
      drawSessionRef.current = null;
      schedulePreview(null, true);
      cancelActivePreviews();
      return;
    }
    if ('button' in e.evt && e.evt.button === 1) return;
    if (effectiveTool === 'PAN') return;

    const world = getPointerWorld();
    if (!world) return;

    const stage = stageRef.current;
    const clickedEmpty = e.target === stage;

    if (effectiveTool === 'SELECT') {
      if (!clickedEmpty) return;
      onSelectIds([]);
      drawSessionRef.current = {
        tool: 'SELECT',
        strokeId: makeUuid(),
        startWorldX: world.x,
        startWorldY: world.y,
        freehandPoints: [],
        eraserHitIds: new Set(),
      };
      schedulePreview({ kind: 'MARQUEE', x: world.x, y: world.y, width: 0, height: 0 }, true);
      return;
    }

    if (effectiveTool === 'TEXT') {
      const id = makeUuid();
      onDispatchOps([
        {
          kind: 'CREATE',
          object: {
            id,
            documentId,
            type: 'TEXT',
            x: Math.round(world.x * 10) / 10,
            y: Math.round(world.y * 10) / 10,
            width: 240,
            height: 44,
            rotation: 0,
            zIndex: nextZIndex,
            props: {
              text: 'Heading',
              fill: stylePrefs.stroke,
              fontSize: Math.max(18, stylePrefs.fontSize),
              align: 'left',
            },
            version: 1,
            deletedAt: null,
          },
        },
      ]);
      onSelectIds([id]);
      onAfterPlaceShape();
      setTimeout(() => onStartTextEdit(id), 0);
      return;
    }

    if (effectiveTool === 'STICKY') {
      const id = makeUuid();
      onDispatchOps([
        {
          kind: 'CREATE',
          object: {
            id,
            documentId,
            type: 'STICKY',
            x: Math.round((world.x - 100) * 10) / 10,
            y: Math.round((world.y - 75) * 10) / 10,
            width: 200,
            height: 150,
            rotation: 0,
            zIndex: nextZIndex,
            props: {
              text: 'New idea',
              fill: stylePrefs.stickyFill,
              textColor: '#111837',
              fontSize: 15,
            },
            version: 1,
            deletedAt: null,
          },
        },
      ]);
      onSelectIds([id]);
      onAfterPlaceShape();
      setTimeout(() => onStartTextEdit(id), 0);
      return;
    }

    const session: DrawSession = {
      tool: effectiveTool,
      strokeId: makeUuid(),
      startWorldX: world.x,
      startWorldY: world.y,
      freehandPoints: [world.x, world.y],
      eraserHitIds: new Set(),
    };
    drawSessionRef.current = session;

    if (effectiveTool === 'FREEHAND') {
      strokeSeqRef.current += 1;
      activeStrokeMetaRef.current = {
        strokeId: session.strokeId,
        tool: 'FREEHAND',
        stroke: stylePrefs.stroke,
        strokeWidth: stylePrefs.strokeWidth,
      };
      strokeThrottle.flushImmediate({
        strokeId: session.strokeId,
        phase: 'start',
        seq: strokeSeqRef.current,
        tool: 'FREEHAND',
        points: [Math.round(world.x * 10) / 10, Math.round(world.y * 10) / 10],
        stroke: stylePrefs.stroke,
        strokeWidth: stylePrefs.strokeWidth,
      });
      schedulePreview(
        {
          kind: 'FREEHAND',
          points: [world.x, world.y],
          stroke: stylePrefs.stroke,
          strokeWidth: stylePrefs.strokeWidth,
        },
        true,
      );
    } else if (
      effectiveTool === 'RECT' ||
      effectiveTool === 'CIRCLE' ||
      effectiveTool === 'LINE' ||
      effectiveTool === 'ARROW'
    ) {
      strokeSeqRef.current += 1;
      activeStrokeMetaRef.current = {
        strokeId: session.strokeId,
        tool: effectiveTool,
        stroke: stylePrefs.stroke,
        strokeWidth: stylePrefs.strokeWidth,
      };
      strokeThrottle.flushImmediate({
        strokeId: session.strokeId,
        phase: 'start',
        seq: strokeSeqRef.current,
        tool: effectiveTool,
        points: [
          Math.round(world.x * 10) / 10,
          Math.round(world.y * 10) / 10,
          Math.round(world.x * 10) / 10,
          Math.round(world.y * 10) / 10,
        ],
        stroke: stylePrefs.stroke,
        strokeWidth: stylePrefs.strokeWidth,
      });
    } else if (effectiveTool === 'ERASER') {
      for (const obj of visibleObjects) {
        if (isObjectHitByPoint(obj, world.x, world.y)) {
          session.eraserHitIds.add(obj.id);
        }
      }
      schedulePreview({ kind: 'ERASER_TRAIL', points: [world.x, world.y] }, true);
    }
  };

  const handlePointerMove = (e: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
    if ('touches' in e.evt && e.evt.touches.length === 2) {
      drawSessionRef.current = null;
      schedulePreview(null, true);
      cancelActivePreviews();
      handleTwoFingerPinch(e.evt.touches);
      return;
    }

    const world = getPointerWorld();
    if (!world) return;

    const session = drawSessionRef.current;
    if (onEmitCursorRef.current) {
      cursorThrottle.schedule({
        x: Math.round(world.x * 10) / 10,
        y: Math.round(world.y * 10) / 10,
        tool: effectiveTool,
        isDrawing: Boolean(session && session.tool !== 'SELECT' && session.tool !== 'PAN'),
      });
    }

    if (!session) return;
    const shiftHeld = 'shiftKey' in e.evt && Boolean(e.evt.shiftKey);

    if (session.tool === 'FREEHAND') {
      const pts = session.freehandPoints;
      const lastX = pts[pts.length - 2] ?? session.startWorldX;
      const lastY = pts[pts.length - 1] ?? session.startWorldY;
      if (Math.hypot(world.x - lastX, world.y - lastY) < 2) return;
      pts.push(world.x, world.y);
      if (activeStrokeMetaRef.current) {
        strokeThrottle.schedule({
          strokeId: session.strokeId,
          phase: 'update',
          seq: ++strokeSeqRef.current,
          tool: 'FREEHAND',
          points: toSafePreviewPoints(pts),
          stroke: stylePrefs.stroke,
          strokeWidth: stylePrefs.strokeWidth,
        });
      }
      schedulePreview({
        kind: 'FREEHAND',
        points: pts.slice(),
        stroke: stylePrefs.stroke,
        strokeWidth: stylePrefs.strokeWidth,
      });
      return;
    }

    if (session.tool === 'ERASER') {
      session.freehandPoints.push(world.x, world.y);
      for (const obj of visibleObjects) {
        if (session.eraserHitIds.has(obj.id)) continue;
        if (isObjectHitByPoint(obj, world.x, world.y)) {
          session.eraserHitIds.add(obj.id);
        }
      }
      schedulePreview({
        kind: 'ERASER_TRAIL',
        points: session.freehandPoints.slice(-36),
      });
      return;
    }

    if (session.tool === 'SELECT') {
      const box = createNormalizedBox(session.startWorldX, session.startWorldY, world.x, world.y);
      schedulePreview({ kind: 'MARQUEE', ...box });
      return;
    }

    if (session.tool === 'RECT' || session.tool === 'CIRCLE') {
      const box = shiftHeld
        ? constrainSquareRect(session.startWorldX, session.startWorldY, world.x, world.y)
        : createNormalizedBox(session.startWorldX, session.startWorldY, world.x, world.y);
      if (activeStrokeMetaRef.current) {
        strokeThrottle.schedule({
          strokeId: session.strokeId,
          phase: 'update',
          seq: ++strokeSeqRef.current,
          tool: session.tool,
          points: [
            Math.round(box.x * 10) / 10,
            Math.round(box.y * 10) / 10,
            Math.round((box.x + box.width) * 10) / 10,
            Math.round((box.y + box.height) * 10) / 10,
          ],
          stroke: stylePrefs.stroke,
          strokeWidth: stylePrefs.strokeWidth,
        });
      }
      schedulePreview({
        kind: session.tool,
        ...box,
        stroke: stylePrefs.stroke,
        fill: stylePrefs.fill,
        strokeWidth: stylePrefs.strokeWidth,
      });
      return;
    }

    if (session.tool === 'LINE' || session.tool === 'ARROW') {
      const end = shiftHeld
        ? constrainLineEndpoint(session.startWorldX, session.startWorldY, world.x, world.y)
        : world;
      const pts: [number, number, number, number] = [
        session.startWorldX,
        session.startWorldY,
        end.x,
        end.y,
      ];
      if (activeStrokeMetaRef.current) {
        strokeThrottle.schedule({
          strokeId: session.strokeId,
          phase: 'update',
          seq: ++strokeSeqRef.current,
          tool: session.tool,
          points: pts.map((n) => Math.round(n * 10) / 10),
          stroke: stylePrefs.stroke,
          strokeWidth: stylePrefs.strokeWidth,
        });
      }
      schedulePreview({
        kind: session.tool,
        points: pts,
        stroke: stylePrefs.stroke,
        strokeWidth: stylePrefs.strokeWidth,
      });
    }
  };

  const handlePointerUp = () => {
    if (pinchRef.current) {
      pinchRef.current = null;
      scheduleViewport(latestViewportRef.current, true);
    }

    const session = drawSessionRef.current;
    if (!session) return;
    drawSessionRef.current = null;
    const lastPreview = latestPreviewRef.current;
    schedulePreview(null, true);

    if (activeStrokeMetaRef.current) {
      const meta = activeStrokeMetaRef.current;
      activeStrokeMetaRef.current = null;
      const committed =
        meta.tool === 'FREEHAND' ? session.freehandPoints.length >= 4 : true;
      strokeThrottle.flushImmediate({
        strokeId: meta.strokeId,
        phase: committed ? 'end' : 'cancel',
        seq: ++strokeSeqRef.current,
        tool: meta.tool,
        points: [],
        stroke: meta.stroke,
        strokeWidth: meta.strokeWidth,
      });
    }

    if (session.tool === 'FREEHAND') {
      if (session.freehandPoints.length < 4) return;
      const simplified = simplifyPointsRDP(session.freehandPoints, 1.2);
      if (simplified.length < 2) return;
      onDispatchOps([
        {
          kind: 'CREATE',
          object: {
            id: makeUuid(),
            documentId,
            type: 'FREEHAND',
            x: 0,
            y: 0,
            width: 0,
            height: 0,
            rotation: 0,
            zIndex: nextZIndex,
            props: {
              stroke: stylePrefs.stroke,
              strokeWidth: stylePrefs.strokeWidth,
              points: simplified,
              opacity: 1,
            },
            version: 1,
            deletedAt: null,
          },
        },
      ]);
      return;
    }

    if (session.tool === 'ERASER') {
      if (session.eraserHitIds.size === 0) return;
      const deleteOps: CanvasOp[] = [];
      for (const id of session.eraserHitIds) {
        const existing = objectsByIdRef.current[id];
        if (existing && existing.deletedAt === null) {
          deleteOps.push({ kind: 'DELETE', objectId: existing.id, baseVersion: existing.version });
        }
      }
      if (deleteOps.length > 0) {
        onDispatchOps(deleteOps);
        onSelectIds([]);
      }
      return;
    }

    if (session.tool === 'SELECT' && lastPreview?.kind === 'MARQUEE') {
      if (lastPreview.width < 4 && lastPreview.height < 4) return;
      const marqueeRect = {
        minX: lastPreview.x,
        minY: lastPreview.y,
        maxX: lastPreview.x + lastPreview.width,
        maxY: lastPreview.y + lastPreview.height,
      };
      const hitIds = objects
        .filter((obj) => rectsIntersect(marqueeRect, getObjectBounds(obj)))
        .map((obj) => obj.id);
      onSelectIds(expandSelectionWithGroups(hitIds, objectsByIdRef.current));
      return;
    }

    if (session.tool === 'RECT' || session.tool === 'CIRCLE') {
      const box =
        lastPreview &&
        (lastPreview.kind === 'RECT' || lastPreview.kind === 'CIRCLE') &&
        (lastPreview.width >= 6 || lastPreview.height >= 6)
          ? {
              x: lastPreview.x,
              y: lastPreview.y,
              width: Math.max(lastPreview.width, 16),
              height: Math.max(lastPreview.height, 16),
            }
          : {
              x: session.startWorldX,
              y: session.startWorldY,
              width: session.tool === 'CIRCLE' ? 120 : 160,
              height: session.tool === 'CIRCLE' ? 120 : 110,
            };
      const id = makeUuid();
      onDispatchOps([
        {
          kind: 'CREATE',
          object: {
            id,
            documentId,
            type: session.tool,
            x: Math.round(box.x * 10) / 10,
            y: Math.round(box.y * 10) / 10,
            width: Math.round(box.width * 10) / 10,
            height: Math.round(box.height * 10) / 10,
            rotation: 0,
            zIndex: nextZIndex,
            props: {
              stroke: stylePrefs.stroke,
              fill: stylePrefs.fill,
              strokeWidth: stylePrefs.strokeWidth,
              ...(session.tool === 'RECT' ? { cornerRadius: 12 } : {}),
            },
            version: 1,
            deletedAt: null,
          },
        },
      ]);
      onSelectIds([id]);
      onAfterPlaceShape();
      return;
    }

    if (session.tool === 'LINE' || session.tool === 'ARROW') {
      const pts: [number, number, number, number] =
        lastPreview && (lastPreview.kind === 'LINE' || lastPreview.kind === 'ARROW')
          ? lastPreview.points
          : [session.startWorldX, session.startWorldY, session.startWorldX + 160, session.startWorldY];
      const rounded: [number, number, number, number] = [
        Math.round(pts[0] * 10) / 10,
        Math.round(pts[1] * 10) / 10,
        Math.round(pts[2] * 10) / 10,
        Math.round(pts[3] * 10) / 10,
      ];
      const id = makeUuid();
      onDispatchOps([
        {
          kind: 'CREATE',
          object: {
            id,
            documentId,
            type: session.tool,
            x: 0,
            y: 0,
            width: 0,
            height: 0,
            rotation: 0,
            zIndex: nextZIndex,
            props: {
              stroke: stylePrefs.stroke,
              strokeWidth: stylePrefs.strokeWidth,
              points: rounded,
              ...(session.tool === 'ARROW' ? { pointerLength: 12, pointerWidth: 10 } : {}),
            },
            version: 1,
            deletedAt: null,
          },
        },
      ]);
      onSelectIds([id]);
      onAfterPlaceShape();
    }
  };

  const handleTwoFingerPinch = (touches: TouchList) => {
    const t1 = touches.item(0);
    const t2 = touches.item(1);
    if (!t1 || !t2) return;

    const dist = Math.max(getTouchDistance(t1, t2), 1);
    const midX = (t1.clientX + t2.clientX) / 2;
    const midY = (t1.clientY + t2.clientY) / 2;
    const rect = stageRef.current?.container().getBoundingClientRect();
    const localMidX = midX - (rect?.left ?? 0);
    const localMidY = midY - (rect?.top ?? 0);

    if (!pinchRef.current) {
      pinchRef.current = { lastDistance: dist, lastMidX: localMidX, lastMidY: localMidY };
      return;
    }

    const prev = pinchRef.current;
    const current = latestViewportRef.current;
    const panned: CanvasViewport = {
      x: current.x + (localMidX - prev.lastMidX),
      y: current.y + (localMidY - prev.lastMidY),
      scale: current.scale,
    };
    const next = zoomAroundPoint(panned, localMidX, localMidY, panned.scale * (dist / prev.lastDistance));
    pinchRef.current = { lastDistance: dist, lastMidX: localMidX, lastMidY: localMidY };
    scheduleViewport(next, false);
  };

  const handleWheel = (e: Konva.KonvaEventObject<WheelEvent>) => {
    e.evt.preventDefault();
    const stage = stageRef.current;
    if (!stage) return;

    const current = latestViewportRef.current;
    if (e.evt.ctrlKey || e.evt.metaKey || Math.abs(e.evt.deltaX) < Math.abs(e.evt.deltaY)) {
      const pointer = stage.getPointerPosition() ?? { x: stageWidth / 2, y: stageHeight / 2 };
      const zoomFactor = e.evt.deltaY > 0 ? 0.9 : 1.1;
      const next = zoomAroundPoint(current, pointer.x, pointer.y, current.scale * zoomFactor);
      scheduleViewport(next, true);
      return;
    }
    scheduleViewport(
      { x: current.x - e.evt.deltaX, y: current.y - e.evt.deltaY, scale: current.scale },
      true,
    );
  };

  const handleDragMove = (e: Konva.KonvaEventObject<DragEvent>) => {
    const stage = stageRef.current;
    if (!stage || e.target !== stage) return;
    scheduleViewport(
      { x: stage.x(), y: stage.y(), scale: latestViewportRef.current.scale },
      false,
    );
  };

  const handleDragEnd = (e: Konva.KonvaEventObject<DragEvent>) => {
    const stage = stageRef.current;
    if (!stage || e.target !== stage) return;
    scheduleViewport(
      { x: stage.x(), y: stage.y(), scale: latestViewportRef.current.scale },
      true,
    );
  };

  const cursorClass =
    effectiveTool === 'PAN'
      ? 'cursor-grab active:cursor-grabbing'
      : effectiveTool === 'TEXT'
        ? 'cursor-text'
        : effectiveTool === 'SELECT'
          ? 'cursor-default'
          : 'cursor-crosshair';

  if (stageWidth <= 0 || stageHeight <= 0) {
    return null;
  }

  return (
    <div className="relative h-full w-full">
      <Stage
        ref={stageRef}
        width={stageWidth}
        height={stageHeight}
        x={viewport.x}
        y={viewport.y}
        scaleX={viewport.scale}
        scaleY={viewport.scale}
        draggable={stageDraggable}
        onWheel={handleWheel}
        onDragMove={handleDragMove}
        onDragEnd={handleDragEnd}
        onMouseDown={handlePointerDown}
        onMouseMove={handlePointerMove}
        onMouseUp={handlePointerUp}
        onMouseLeave={handlePointerUp}
        onTouchStart={handlePointerDown}
        onTouchMove={handlePointerMove}
        onTouchEnd={handlePointerUp}
        className={cursorClass}
      >
        {/* Layer 1: Non-listening infinite dot grid */}
        <DotGridLayer
          enabled={gridEnabled}
          viewport={viewport}
          stageWidth={stageWidth}
          stageHeight={stageHeight}
        />

        {/* Layer 2: Persisted/committed canvas objects (viewport culled) */}
        <Layer listening={selectInteractive}>
          {visibleObjects.map((obj) => (
            <CanvasObjectNode
              key={obj.id}
              workspaceId={workspaceId}
              object={obj}
              interactive={selectInteractive}
              isEditingText={editingTextId === obj.id}
              registerNode={registerNode}
              onSelect={handleSelectObject}
              onDragStartNode={handleDragStartNode}
              onDragMoveNode={handleDragMoveNode}
              onDragEndNode={handleDragEndNode}
              onDoubleClickEdit={onStartTextEdit}
            />
          ))}
        </Layer>

        {/* Layer 3a: Ephemeral local pointer-move previews */}
        <ActivePreviewLayer preview={preview} />

        {/* Layer 3b: Ephemeral remote stroke & drag/transform previews */}
        <RemotePreviewsLayer store={ephemeralStore} objectsById={objectsById} />

        {/* Layer 4: Atomic multi-node selection transformer */}
        <CanvasTransformer
          selectedIds={selectedIds}
          nodesMapRef={nodesMapRef}
          objectsByIdRef={objectsByIdRef}
          active={selectInteractive && editingTextId === null}
          onCommitTransformOps={onDispatchOps}
          onTransformPreview={handleTransformPreview}
        />
      </Stage>

      {/* Screen-space crisp remote collaborator cursors */}
      <RemoteCursorsOverlay
        store={ephemeralStore}
        viewport={viewport}
        stageWidth={stageWidth}
        stageHeight={stageHeight}
      />
    </div>
  );
}
