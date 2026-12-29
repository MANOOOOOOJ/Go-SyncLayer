import type { CanvasObjectDTO } from '@synclayer/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { computeSceneBounds, getObjectBounds } from '../components/whiteboard/engine/geometry';
import {
  MAX_ZOOM,
  MIN_ZOOM,
  clampScale,
  fitViewportToObjects,
  getVisibleWorldRect,
  isObjectInViewport,
  loadLocalViewport,
  saveLocalViewport,
  zoomAroundPoint,
} from '../components/whiteboard/engine/viewport';

const BASE_OBJ = {
  documentId: '22222222-2222-4222-8222-222222222222',
  rotation: 0,
  zIndex: 1,
  version: 1,
  revision: 1,
  createdById: null,
  updatedById: null,
  deletedAt: null,
  updatedAt: '2026-12-28T05:00:00.000Z',
};

describe('Whiteboard geometry & viewport helpers (6B)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('computes accurate bounds for top-left shapes and offset-translated connectors/freehand', () => {
    const rect: CanvasObjectDTO = {
      ...BASE_OBJ,
      id: 'o-rect',
      type: 'RECT',
      x: 50,
      y: 80,
      width: 200,
      height: 100,
      props: { stroke: '#111837', fill: '#FCE7F3', strokeWidth: 2 },
    };
    expect(getObjectBounds(rect)).toEqual({ minX: 50, minY: 80, maxX: 250, maxY: 180 });

    const arrow: CanvasObjectDTO = {
      ...BASE_OBJ,
      id: 'o-arrow',
      type: 'ARROW',
      x: 30,
      y: -10,
      width: 0,
      height: 0,
      props: { stroke: '#8B5CF6', strokeWidth: 2, points: [100, 100, 300, 200] },
    };
    const arrowBounds = getObjectBounds(arrow);
    expect(arrowBounds.minX).toBeLessThanOrEqual(130);
    expect(arrowBounds.maxX).toBeGreaterThanOrEqual(330);
    expect(arrowBounds.minY).toBeLessThanOrEqual(90);
    expect(arrowBounds.maxY).toBeGreaterThanOrEqual(190);

    const scene = computeSceneBounds([rect, arrow]);
    expect(scene?.minX).toBe(50);
    expect(scene?.maxX).toBeGreaterThanOrEqual(330);
  });

  it('clamps zoom scale and preserves anchor world point during zoomAroundPoint', () => {
    expect(clampScale(0.01)).toBe(MIN_ZOOM);
    expect(clampScale(99)).toBe(MAX_ZOOM);
    expect(clampScale(Number.NaN)).toBe(1);

    const start = { x: 120, y: -40, scale: 1 };
    const anchorX = 500;
    const anchorY = 300;
    const worldBeforeX = (anchorX - start.x) / start.scale;
    const worldBeforeY = (anchorY - start.y) / start.scale;

    const next = zoomAroundPoint(start, anchorX, anchorY, 2);
    const worldAfterX = (anchorX - next.x) / next.scale;
    const worldAfterY = (anchorY - next.y) / next.scale;

    expect(next.scale).toBe(2);
    expect(worldAfterX).toBeCloseTo(worldBeforeX, 5);
    expect(worldAfterY).toBeCloseTo(worldBeforeY, 5);
  });

  it('fits objects comfortably inside stage and culls off-screen objects', () => {
    const objA: CanvasObjectDTO = {
      ...BASE_OBJ,
      id: 'a',
      type: 'RECT',
      x: 0,
      y: 0,
      width: 400,
      height: 300,
      props: { stroke: '#111837', fill: '#EDE9FE', strokeWidth: 2 },
    };
    const objFar: CanvasObjectDTO = {
      ...BASE_OBJ,
      id: 'far',
      type: 'RECT',
      x: 5000,
      y: 5000,
      width: 100,
      height: 100,
      props: { stroke: '#111837', fill: '#DBEAFE', strokeWidth: 2 },
    };

    const fitted = fitViewportToObjects([objA], 1000, 600, 60);
    expect(fitted.scale).toBeGreaterThanOrEqual(MIN_ZOOM);
    expect(fitted.scale).toBeLessThanOrEqual(1.25);

    const visible = getVisibleWorldRect({ x: 0, y: 0, scale: 1 }, 1000, 600, 120);
    expect(isObjectInViewport(objA, visible)).toBe(true);
    expect(isObjectInViewport(objFar, visible)).toBe(false);
  });

  it('persists and restores per-document viewport cleanly in localStorage', () => {
    expect(loadLocalViewport('doc-1')).toBeNull();
    saveLocalViewport('doc-1', { x: 42.126, y: -18.5, scale: 1.4567 });
    expect(loadLocalViewport('doc-1')).toEqual({ x: 42.13, y: -18.5, scale: 1.457 });
    localStorage.setItem('sl_viewport_bad', '{broken');
    expect(loadLocalViewport('bad')).toBeNull();
  });
});
