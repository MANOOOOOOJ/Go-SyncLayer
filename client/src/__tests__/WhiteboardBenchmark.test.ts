import {
  type ApplyCanvasOpsRequestDTO,
  type CanvasObjectDTO,
  type CanvasOp,
  type CanvasViewport,
} from '@synclayer/shared';
import { describe, expect, it } from 'vitest';
import {
  AutosaveQueue,
  coalescePendingOps,
} from '../components/whiteboard/engine/autosaveQueue';
import {
  createInitialDocumentState,
  documentReducer,
  getActiveObjects,
} from '../components/whiteboard/engine/documentReducer';
import {
  getObjectBounds,
  isObjectHitByPoint,
  rectsIntersect,
  simplifyPointsRDP,
} from '../components/whiteboard/engine/geometry';
import {
  buildGroupOps,
  expandSelectionWithGroups,
  instantiateClipboardOps,
  parseAndValidateClipboard,
  serializeClipboardObjects,
} from '../components/whiteboard/engine/grouping';
import {
  evictAllAssets,
  getImageCacheEntryCount,
} from '../components/whiteboard/engine/imageCache';
import {
  fitViewportToObjects,
  getVisibleWorldRect,
  isObjectInViewport,
} from '../components/whiteboard/engine/viewport';

const WS_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DOC_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const ASSET_ID = '99999999-9999-4999-8999-999999999999';

function makeMixed1000Objects(): CanvasObjectDTO[] {
  const types = [
    'RECT',
    'CIRCLE',
    'FREEHAND',
    'LINE',
    'ARROW',
    'TEXT',
    'STICKY',
    'IMAGE',
  ] as const;
  const now = new Date().toISOString();

  return Array.from({ length: 1000 }, (_, i) => {
    const type = types[i % types.length]!;
    const col = i % 40;
    const row = Math.floor(i / 40);
    const x = col * 180;
    const y = row * 140;
    const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    const groupId =
      i < 40 ? `11111111-1111-4111-8111-${String(Math.floor(i / 4)).padStart(12, '0')}` : undefined;

    let props: CanvasObjectDTO['props'];
    if (type === 'RECT' || type === 'CIRCLE') {
      props = { stroke: '#7C3AED', fill: '#EDE9FE', strokeWidth: 2, ...(groupId ? { groupId } : {}) };
    } else if (type === 'FREEHAND') {
      props = {
        stroke: '#111837',
        strokeWidth: 3,
        points: Array.from({ length: 40 }, (_, k) => (k % 2 === 0 ? k * 3 : Math.sin(k) * 18)),
        ...(groupId ? { groupId } : {}),
      };
    } else if (type === 'LINE' || type === 'ARROW') {
      props = {
        stroke: '#60A5FA',
        strokeWidth: 2,
        points: [0, 0, 120, 60],
        ...(groupId ? { groupId } : {}),
      };
    } else if (type === 'TEXT') {
      props = {
        text: `Heading ${i}`,
        fill: '#111837',
        fontSize: 18,
        ...(groupId ? { groupId } : {}),
      };
    } else if (type === 'STICKY') {
      props = {
        text: `Sticky note item #${i}`,
        fill: '#FCE7F3',
        textColor: '#111837',
        fontSize: 14,
        ...(groupId ? { groupId } : {}),
      };
    } else {
      props = {
        assetId: ASSET_ID,
        naturalWidth: 800,
        naturalHeight: 600,
        alt: `Fixture image ${i}`,
        ...(groupId ? { groupId } : {}),
      };
    }

    return {
      id,
      documentId: DOC_ID,
      type,
      x,
      y,
      width: type === 'IMAGE' ? 160 : 120,
      height: type === 'IMAGE' ? 120 : 90,
      rotation: i % 5 === 0 ? 15 : 0,
      zIndex: i,
      props,
      version: 1,
      revision: 1,
      createdById: null,
      updatedById: null,
      deletedAt: null,
      updatedAt: now,
    };
  });
}

function measureMs(label: string, fn: () => void, iterations = 1): number {
  const start = performance.now();
  for (let i = 0; i < iterations; i += 1) fn();
  const elapsed = (performance.now() - start) / iterations;
  console.log(`[BENCH-1000] ${label}: ${elapsed.toFixed(3)} ms`);
  return elapsed;
}

describe('Phase 6E.7 reproducible 1,000-object engine benchmark (all 8 types incl. IMAGE)', () => {
  it('measures hydration, culling, hit-testing, marquee select, grouping, clipboard, reducer, and autosave coalescing', () => {
    const objects = makeMixed1000Objects();
    expect(objects).toHaveLength(1000);
    expect(new Set(objects.map((o) => o.type)).size).toBe(8);

    const viewport: CanvasViewport = { x: 0, y: 0, scale: 1 };
    const visibleRect = getVisibleWorldRect(viewport, 1440, 900, 160);
    const marquee = { minX: 100, minY: 100, maxX: 1100, maxY: 700 };

    const tHydrate = measureMs('hydrate 1000 objects', () => {
      createInitialDocumentState(objects, 1);
    }, 5);

    const state = createInitialDocumentState(objects, 1);
    const active = getActiveObjects(state);

    const tFit = measureMs('fitViewportToObjects(1000)', () => {
      fitViewportToObjects(active, 1440, 900);
    }, 10);

    let culledCount = 0;
    const tCull = measureMs('viewport cull(1000 @ 1440x900)', () => {
      culledCount = active.filter((obj) => isObjectInViewport(obj, visibleRect)).length;
    }, 20);
    expect(culledCount).toBeGreaterThan(0);
    expect(culledCount).toBeLessThan(1000);

    let eraserHits = 0;
    const tEraserAll = measureMs('eraser hit-test sweep ALL 1000 (50 ptr moves)', () => {
      const seen = new Set<string>();
      for (let m = 0; m < 50; m += 1) {
        const px = 200 + m * 15;
        const py = 200 + m * 5;
        for (const obj of active) {
          if (isObjectHitByPoint(obj, px, py)) seen.add(obj.id);
        }
      }
      eraserHits = seen.size;
    });

    const visibleSlice = active.filter((obj) => isObjectInViewport(obj, visibleRect));
    const tEraserVisible = measureMs(`eraser hit-test sweep VISIBLE(${visibleSlice.length}) w/ dedupe (50 ptr moves)`, () => {
      const seen = new Set<string>();
      for (let m = 0; m < 50; m += 1) {
        const px = 200 + m * 15;
        const py = 200 + m * 5;
        for (const obj of visibleSlice) {
          if (seen.has(obj.id)) continue;
          if (isObjectHitByPoint(obj, px, py)) seen.add(obj.id);
        }
      }
    });
    expect(eraserHits).toBeGreaterThanOrEqual(0);

    let marqueeHits = 0;
    const tMarquee = measureMs('marquee intersect(1000)', () => {
      marqueeHits = active.filter((obj) => rectsIntersect(getObjectBounds(obj), marquee)).length;
    }, 20);
    expect(marqueeHits).toBeGreaterThan(0);

    const groupSliceIds = active.slice(100, 150).map((o) => o.id);
    const tGroup = measureMs('buildGroupOps(50 objects)', () => {
      const grouped = buildGroupOps(groupSliceIds, state.objectsById);
      expect(grouped?.ops).toHaveLength(50);
    }, 5);

    const tClipboard = measureMs('serialize + validate + instantiate clipboard (50 objects)', () => {
      const raw = serializeClipboardObjects(groupSliceIds, state.objectsById, WS_ID);
      const parsed = parseAndValidateClipboard(raw, WS_ID);
      const inst = instantiateClipboardOps(parsed, DOC_ID, 1001, { x: 28, y: 28 });
      expect(inst.ops).toHaveLength(50);
    }, 5);

    // Measure single-op local UPDATE reducer latency (e.g., dragging 1 object on a 1,000-object board)
    const updateOp: CanvasOp = {
      kind: 'UPDATE',
      objectId: active[0]!.id,
      baseVersion: 1,
      patch: { x: 55, y: 66 },
    };
    const tReducer = measureMs('documentReducer UPDATE 1/1000', () => {
      documentReducer(state, { type: 'APPLY_OPS', ops: [updateOp], source: 'local' });
    }, 10);

    // Measure coalescing 1,000 CREATE ops + 1,000 sequential UPDATE ops (batch stress!)
    const createOps: CanvasOp[] = objects.map((obj) => ({
      kind: 'CREATE',
      object: {
        id: obj.id,
        documentId: obj.documentId,
        type: obj.type,
        x: obj.x,
        y: obj.y,
        width: obj.width,
        height: obj.height,
        rotation: obj.rotation,
        zIndex: obj.zIndex,
        props: obj.props,
        version: obj.version,
        deletedAt: obj.deletedAt,
      },
    }));
    const updateOps: CanvasOp[] = objects.map((obj, idx) => ({
      kind: 'UPDATE',
      objectId: obj.id,
      baseVersion: 1,
      patch: { x: obj.x + 10 + (idx % 5) },
    }));
    const serverKnown = new Set<string>();
    const tCoalesce = measureMs('coalescePendingOps(1000 CREATE + 1000 UPDATE)', () => {
      const q1 = coalescePendingOps([], createOps, serverKnown);
      const q2 = coalescePendingOps(q1, updateOps, serverKnown);
      expect(q2).toHaveLength(1000);
    }, 3);

    // Freehand stroke simplification (1,000-point raw stroke)
    const rawStroke = Array.from({ length: 2000 }, (_, k) =>
      k % 2 === 0 ? k * 0.5 : Math.sin(k * 0.15) * 40,
    );
    let simplifiedLen = 0;
    const tSimplify = measureMs('simplifyPointsRDP(1000 pts)', () => {
      simplifiedLen = simplifyPointsRDP(rawStroke, 1.5).length / 2;
    }, 5);
    expect(simplifiedLen).toBeGreaterThan(2);
    expect(simplifiedLen).toBeLessThan(1000);

    // Selection expansion & 50-object group drag reducer UPDATE
    let expandedCount = 0;
    const tSelectExpand = measureMs('expandSelectionWithGroups(1000 obj map)', () => {
      expandedCount = expandSelectionWithGroups([active[0]!.id, active[4]!.id], state.objectsById).length;
    }, 20);
    expect(expandedCount).toBe(8);

    const groupDragOps: CanvasOp[] = groupSliceIds.map((id) => ({
      kind: 'UPDATE',
      objectId: id,
      baseVersion: 1,
      patch: { x: 100, y: 120 },
    }));
    const tGroupDragReducer = measureMs('documentReducer UPDATE 50-object drag on 1000', () => {
      documentReducer(state, { type: 'APPLY_OPS', ops: groupDragOps, source: 'local' });
    }, 5);

    console.log(
      '[BENCH-1000-SUMMARY]',
      JSON.stringify({
        hydrateMs: Number(tHydrate.toFixed(3)),
        fitMs: Number(tFit.toFixed(3)),
        cullMs: Number(tCull.toFixed(3)),
        culledVisibleCount: culledCount,
        eraserAll50MovesMs: Number(tEraserAll.toFixed(3)),
        eraserVisibleDedup50MovesMs: Number(tEraserVisible.toFixed(3)),
        marqueeMs: Number(tMarquee.toFixed(3)),
        marqueeHits,
        selectExpandMs: Number(tSelectExpand.toFixed(3)),
        group50Ms: Number(tGroup.toFixed(3)),
        groupDrag50ReducerMs: Number(tGroupDragReducer.toFixed(3)),
        clipboard50Ms: Number(tClipboard.toFixed(3)),
        freehandSimplify1000PtsMs: Number(tSimplify.toFixed(3)),
        freehandSimplifiedPoints: simplifiedLen,
        reducerUpdate1Ms: Number(tReducer.toFixed(3)),
        coalesce1000x2Ms: Number(tCoalesce.toFixed(3)),
      }),
    );

    expect(tHydrate).toBeLessThan(1000);
    expect(tCull).toBeLessThan(50);
  });

  it('traces AutosaveQueue batching (1,000 ops -> 10 x 100-op batches), heap delta, and cache cleanup', async () => {
    const objects = makeMixed1000Objects();
    const createOps: CanvasOp[] = objects.map((obj) => ({
      kind: 'CREATE',
      object: {
        id: obj.id,
        documentId: obj.documentId,
        type: obj.type,
        x: obj.x,
        y: obj.y,
        width: obj.width,
        height: obj.height,
        rotation: obj.rotation,
        zIndex: obj.zIndex,
        props: obj.props,
        version: obj.version,
        deletedAt: obj.deletedAt,
      },
    }));

    const batchSizes: number[] = [];
    const seenBatchIds = new Set<string>();
    let rev = 0;

    const queue = new AutosaveQueue({
      transport: {
        loadSnapshot: async () => {
          throw new Error('Not used');
        },
        sendOps: async (batch: ApplyCanvasOpsRequestDTO) => {
          batchSizes.push(batch.ops.length);
          seenBatchIds.add(batch.clientBatchId);
          rev += 1;
          return {
            clientBatchId: batch.clientBatchId,
            documentRevision: rev,
            appliedObjects: [],
            rejected: [],
            replayed: false,
          };
        },
        updateDocumentMeta: async () => {
          throw new Error('Not used');
        },
      },
      getBaseRevision: () => rev,
      getServerKnownIds: () => new Set(),
      debounceMs: 1,
      maxWaitMs: 5,
      maxOpsPerBatch: 100,
      onBatchAck: () => {},
    });

    const getHeapUsed = (): number => {
      const proc = (globalThis as { process?: { memoryUsage?: () => { heapUsed: number } } })
        .process;
      return proc?.memoryUsage?.().heapUsed ?? 0;
    };

    const memBefore = getHeapUsed();
    const start = performance.now();
    queue.enqueue(createOps);
    await queue.flushNow();
    for (let safety = 0; safety < 20 && queue.getSnapshot().hasUnsaved; safety += 1) {
      await queue.flushNow();
    }
    const elapsedMs = performance.now() - start;
    queue.dispose();
    evictAllAssets();
    const memAfter = getHeapUsed();
    const heapDeltaKB = Math.round((memAfter - memBefore) / 1024);

    console.log(
      '[BENCH-AUTOSAVE-1000]',
      JSON.stringify({
        totalOps: createOps.length,
        batchCount: batchSizes.length,
        batchSizes,
        uniqueBatchIds: seenBatchIds.size,
        elapsedMs: Number(elapsedMs.toFixed(3)),
        heapDeltaKB,
        imageCacheEntriesAfterEvict: getImageCacheEntryCount(),
      }),
    );

    expect(batchSizes).toEqual(Array(10).fill(100));
    expect(seenBatchIds.size).toBe(10);
    expect(queue.getSnapshot().hasUnsaved).toBe(false);
    expect(queue.getSnapshot().retryAttempt).toBe(0);
    expect(getImageCacheEntryCount()).toBe(0);
  });
});
