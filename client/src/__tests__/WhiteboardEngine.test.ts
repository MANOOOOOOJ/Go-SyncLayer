import type { CanvasObjectDTO } from '@synclayer/shared';
import { describe, expect, it } from 'vitest';
import {
  applyCanvasOpsToState,
  createInitialDocumentState,
  getActiveObjects,
  getNextZIndex,
} from '../components/whiteboard/engine/documentReducer';
import {
  constrainLineEndpoint,
  constrainSquareRect,
  isObjectHitByPoint,
  screenToWorld,
  simplifyPointsRDP,
  worldToScreen,
} from '../components/whiteboard/engine/geometry';

const DOC_ID = '22222222-2222-4222-8222-222222222222';

function makeRect(id: string, zIndex: number, x = 0, y = 0): CanvasObjectDTO {
  return {
    id,
    documentId: DOC_ID,
    type: 'RECT',
    x,
    y,
    width: 120,
    height: 80,
    rotation: 0,
    zIndex,
    props: { stroke: '#7C3AED', fill: '#EDE9FE', strokeWidth: 2 },
    version: 1,
    revision: 0,
    createdById: null,
    updatedById: null,
    deletedAt: null,
    createdAt: '2026-12-28T05:00:00.000Z',
    updatedAt: '2026-12-28T05:00:00.000Z',
  };
}

describe('Milestone 6C documentReducer & geometry', () => {
  it('applies CREATE, UPDATE, DELETE, RESTORE and keeps deterministic zOrder', () => {
    const initial = createInitialDocumentState([makeRect('b', 5), makeRect('a', 2)], 3);
    expect(initial.zOrder).toEqual(['a', 'b']);
    expect(getNextZIndex(initial)).toBe(6);

    const afterCreate = applyCanvasOpsToState(
      initial,
      [
        {
          kind: 'CREATE',
          object: {
            id: 'c',
            documentId: DOC_ID,
            type: 'STICKY',
            x: 10,
            y: 10,
            width: 200,
            height: 150,
            rotation: 0,
            zIndex: 6,
            props: { text: 'Note', fill: '#FCE7F3', textColor: '#111837', fontSize: 15 },
            version: 1,
            deletedAt: null,
          },
        },
      ],
      'local',
    );
    expect(afterCreate.zOrder).toEqual(['a', 'b', 'c']);
    expect(afterCreate.localEditCount).toBe(1);

    const afterUpdate = applyCanvasOpsToState(
      afterCreate,
      [{ kind: 'UPDATE', objectId: 'a', baseVersion: 1, patch: { x: 40, zIndex: 10 } }],
      'local',
    );
    expect(afterUpdate.zOrder).toEqual(['b', 'c', 'a']);
    // In 6D, object.version stays at last acknowledged server version until server ack advances it.
    expect(afterUpdate.objectsById.a?.version).toBe(1);
    expect(afterUpdate.objectsById.a?.x).toBe(40);

    const afterDelete = applyCanvasOpsToState(
      afterUpdate,
      [{ kind: 'DELETE', objectId: 'b', baseVersion: 1 }],
      'local',
    );
    expect(afterDelete.zOrder).toEqual(['c', 'a']);
    expect(getActiveObjects(afterDelete)).toHaveLength(2);
    expect(afterDelete.objectsById.b?.deletedAt).not.toBeNull();

    const afterRestore = applyCanvasOpsToState(
      afterDelete,
      [{ kind: 'RESTORE', objectId: 'b', baseVersion: 2 }],
      'local',
    );
    expect(afterRestore.zOrder).toEqual(['b', 'c', 'a']);
    expect(afterRestore.objectsById.b?.deletedAt).toBeNull();
  });

  it('round-trips screenToWorld and worldToScreen accurately', () => {
    const vp = { x: 140, y: -60, scale: 1.5 };
    const world = screenToWorld({ x: 440, y: 240 }, vp);
    expect(world).toEqual({ x: 200, y: 200 });
    expect(worldToScreen(world, vp)).toEqual({ x: 440, y: 240 });
  });

  it('simplifies collinear freehand points via RDP and keeps endpoints', () => {
    const flat: number[] = [];
    for (let i = 0; i <= 40; i++) {
      flat.push(i * 10, 50);
    }
    const simplified = simplifyPointsRDP(flat, 1.2);
    expect(simplified).toEqual([0, 50, 400, 50]);
  });

  it('constrains Shift square rects and 45-degree connector endpoints', () => {
    expect(constrainSquareRect(100, 100, 220, 150)).toEqual({
      x: 100,
      y: 100,
      width: 120,
      height: 120,
    });
    const snapped = constrainLineEndpoint(0, 0, 100, 8);
    expect(snapped.y).toBeCloseTo(0, 1);
    expect(snapped.x).toBeGreaterThan(95);
  });

  it('detects eraser hits accurately for rects and diagonal arrows', () => {
    const rect = makeRect('r', 1, 50, 50);
    expect(isObjectHitByPoint(rect, 100, 80)).toBe(true);
    expect(isObjectHitByPoint(rect, 400, 400)).toBe(false);

    const arrow: CanvasObjectDTO = {
      ...makeRect('ar', 2, 10, 10),
      type: 'ARROW',
      width: 0,
      height: 0,
      props: { stroke: '#8B5CF6', strokeWidth: 3, points: [0, 0, 100, 100] },
    };
    expect(isObjectHitByPoint(arrow, 60, 60)).toBe(true);
    expect(isObjectHitByPoint(arrow, 100, 20)).toBe(false);
  });
});
