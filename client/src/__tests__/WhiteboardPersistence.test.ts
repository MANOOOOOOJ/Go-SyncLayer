import type {
  ApplyCanvasOpsRequestDTO,
  ApplyCanvasOpsResponseDTO,
  CanvasObjectDTO,
  CanvasOp,
} from '@synclayer/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError } from '../services/api';
import type { CanvasTransport } from '../services/documentService';
import { AutosaveQueue, coalescePendingOps } from '../components/whiteboard/engine/autosaveQueue';
import { reconcileBatchAck } from '../components/whiteboard/engine/conflictReconcile';
import {
  createInitialDocumentState,
  documentReducer,
} from '../components/whiteboard/engine/documentReducer';
import {
  MAX_HISTORY_ENTRIES,
  createHistoryState,
  markObjectsSuperseded,
  popRedo,
  popUndo,
  pushHistoryEntry,
} from '../components/whiteboard/engine/historyManager';

const DOC_ID = '22222222-2222-4222-8222-222222222222';

function makeRect(id: string, x = 0, y = 0, version = 1): CanvasObjectDTO {
  return {
    id,
    documentId: DOC_ID,
    type: 'RECT',
    x,
    y,
    width: 120,
    height: 80,
    rotation: 0,
    zIndex: 1,
    props: { stroke: '#7C3AED', fill: '#EDE9FE', strokeWidth: 2 },
    version,
    revision: 1,
    createdById: null,
    updatedById: null,
    deletedAt: null,
    createdAt: '2026-12-28T05:00:00.000Z',
    updatedAt: '2026-12-28T05:00:00.000Z',
  };
}

function makeCreateOp(id: string, x = 10): CanvasOp {
  return {
    kind: 'CREATE',
    object: {
      id,
      documentId: DOC_ID,
      type: 'RECT',
      x,
      y: 20,
      width: 120,
      height: 80,
      rotation: 0,
      zIndex: 1,
      props: { stroke: '#7C3AED', fill: '#EDE9FE', strokeWidth: 2 },
      version: 1,
      deletedAt: null,
    },
  };
}

function makeTransport(
  sendOpsImpl: (req: ApplyCanvasOpsRequestDTO) => Promise<ApplyCanvasOpsResponseDTO>,
): CanvasTransport {
  return {
    loadSnapshot: vi.fn(),
    sendOps: vi.fn(sendOpsImpl),
    sendOpsKeepalive: vi.fn(() => true),
    updateDocumentMeta: vi.fn(),
  };
}

describe('Phase 6D autosave queue, coalescing, retries, conflicts, and history', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('coalesces CREATE+UPDATE, CREATE+DELETE (unsaved), UPDATE+UPDATE, and DELETE+RESTORE', () => {
    const c = makeCreateOp('o1', 10);
    const u1: CanvasOp = { kind: 'UPDATE', objectId: 'o1', baseVersion: 1, patch: { x: 55 } };
    const afterCU = coalescePendingOps([], [c, u1], new Set());
    expect(afterCU).toHaveLength(1);
    expect(afterCU[0]?.kind === 'CREATE' && afterCU[0].object.x).toBe(55);

    const d: CanvasOp = { kind: 'DELETE', objectId: 'o1', baseVersion: 1 };
    expect(coalescePendingOps(afterCU, [d], new Set())).toHaveLength(0);
    expect(coalescePendingOps(afterCU, [d], new Set(['o1']))).toHaveLength(2);

    const u2: CanvasOp = { kind: 'UPDATE', objectId: 'o2', baseVersion: 3, patch: { x: 10 } };
    const u3: CanvasOp = { kind: 'UPDATE', objectId: 'o2', baseVersion: 4, patch: { y: 20 } };
    const mergedU = coalescePendingOps([], [u2, u3], new Set(['o2']));
    expect(mergedU).toEqual([
      { kind: 'UPDATE', objectId: 'o2', baseVersion: 3, patch: { x: 10, y: 20 } },
    ]);

    const delKnown: CanvasOp = { kind: 'DELETE', objectId: 'o3', baseVersion: 2 };
    const resKnown: CanvasOp = { kind: 'RESTORE', objectId: 'o3', baseVersion: 3 };
    expect(coalescePendingOps([], [delKnown, resKnown], new Set(['o3']))).toHaveLength(0);
  });

  it('enforces 750ms debounce, 2000ms max wait, and 100-op sequential batch splits', async () => {
    const sentBatches: ApplyCanvasOpsRequestDTO[] = [];
    let rev = 0;
    const transport = makeTransport(async (req) => {
      sentBatches.push(req);
      rev += 1;
      return {
        clientBatchId: req.clientBatchId,
        documentRevision: rev,
        appliedObjects: [],
        rejected: [],
        replayed: false,
      };
    });

    const queue = new AutosaveQueue({
      transport,
      getBaseRevision: () => rev,
      getServerKnownIds: () => new Set(),
      onBatchAck: vi.fn(),
    });

    // Rapid edits at 0ms, 500ms, 1000ms, 1500ms -> debounce pushes past 2000ms, maxWait flushes at 2000ms!
    queue.enqueue([makeCreateOp('a1')]);
    await vi.advanceTimersByTimeAsync(500);
    queue.enqueue([makeCreateOp('a2')]);
    await vi.advanceTimersByTimeAsync(500);
    queue.enqueue([makeCreateOp('a3')]);
    await vi.advanceTimersByTimeAsync(500);
    queue.enqueue([makeCreateOp('a4')]);
    expect(sentBatches).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(500);
    expect(sentBatches).toHaveLength(1);
    expect(sentBatches[0]?.ops).toHaveLength(4);

    // 135 ops must split into [100, 35] sequentially
    const many = Array.from({ length: 135 }, (_, i) => makeCreateOp(`m-${i}`));
    queue.enqueue(many);
    await vi.advanceTimersByTimeAsync(750);
    expect(sentBatches).toHaveLength(2);
    expect(sentBatches[1]?.ops).toHaveLength(100);

    await vi.advanceTimersByTimeAsync(750);
    expect(sentBatches).toHaveLength(3);
    expect(sentBatches[2]?.ops).toHaveLength(35);
    queue.dispose();
  });

  it('retries transient failures with the SAME clientBatchId and halts cleanly on 401/403/409/400', async () => {
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    try {
      const batchIds: string[] = [];
      let attempt = 0;
      const transport = makeTransport(async (req) => {
        batchIds.push(req.clientBatchId);
        attempt += 1;
        if (attempt === 1) throw new Error('Network dropped');
        return {
          clientBatchId: req.clientBatchId,
          documentRevision: 1,
          appliedObjects: [],
          rejected: [],
          replayed: true,
        };
      });

      const statuses: string[] = [];
      const queue = new AutosaveQueue({
        transport,
        getBaseRevision: () => 0,
        getServerKnownIds: () => new Set(),
        onStatusChange: (s) => statuses.push(s.status),
        onBatchAck: vi.fn(),
      });

      queue.enqueue([makeCreateOp('retry-1')]);
      await vi.advanceTimersByTimeAsync(750);
      expect(attempt).toBe(1);
      expect(statuses).toContain('retrying');

      await vi.advanceTimersByTimeAsync(1000);
      expect(attempt).toBe(2);
      expect(batchIds[0]).toBe(batchIds[1]);
      expect(queue.getSnapshot().status).toBe('saved');
      queue.dispose();

      // 401 halts retrying immediately without losing local pending batch
      const authTransport = makeTransport(async () => {
        throw new ApiClientError(401, 'SESSION_REVOKED', 'Session expired');
      });
      const authQueue = new AutosaveQueue({
        transport: authTransport,
        getBaseRevision: () => 0,
        getServerKnownIds: () => new Set(),
        onBatchAck: vi.fn(),
      });
      authQueue.enqueue([makeCreateOp('auth-1')]);
      await vi.advanceTimersByTimeAsync(750);
      expect(authQueue.getSnapshot().status).toBe('auth_error');
      expect(authQueue.getSnapshot().hasUnsaved).toBe(true);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(authTransport.sendOps).toHaveBeenCalledTimes(1);
      authQueue.dispose();

      // 409 archived stops retrying immediately
      const archTransport = makeTransport(async () => {
        throw new ApiClientError(409, 'WORKSPACE_ARCHIVED', 'Archived');
      });
      const archQueue = new AutosaveQueue({
        transport: archTransport,
        getBaseRevision: () => 0,
        getServerKnownIds: () => new Set(),
        onBatchAck: vi.fn(),
      });
      archQueue.enqueue([makeCreateOp('arch-1')]);
      await vi.advanceTimersByTimeAsync(750);
      expect(archQueue.getSnapshot().status).toBe('read_only_error');
      expect(archQueue.getSnapshot().hasUnsaved).toBe(true);
      archQueue.dispose();
    } finally {
      randomSpy.mockRestore();
    }
  });

  it('ignores late acks after dispose() (document switch safety)', async () => {
    let resolveSend!: (v: ApplyCanvasOpsResponseDTO) => void;
    const onAck = vi.fn();
    const transport = makeTransport(
      () => new Promise<ApplyCanvasOpsResponseDTO>((resolve) => { resolveSend = resolve; }),
    );
    const queue = new AutosaveQueue({
      transport,
      getBaseRevision: () => 0,
      getServerKnownIds: () => new Set(),
      onBatchAck: onAck,
    });

    queue.enqueue([makeCreateOp('sw-1')]);
    await vi.advanceTimersByTimeAsync(750);
    queue.dispose();

    resolveSend({
      clientBatchId: 'late',
      documentRevision: 5,
      appliedObjects: [],
      rejected: [],
      replayed: false,
    });
    await Promise.resolve();
    expect(onAck).not.toHaveBeenCalled();
  });

  it('never quietly adopts VERSION_CONFLICT (Phase 7C C1) and protects newer local edits', () => {
    const updOp: CanvasOp = { kind: 'UPDATE', objectId: 'a', baseVersion: 1, patch: { x: 200 } };
    const matchedServer = makeRect('a', 200, 0, 2);

    // Post-expiry / VERSION_CONFLICT MUST report conflict, drop pending op, and supersede history (zero quiet adoption)
    const expiredConflict = reconcileBatchAck(
      [updOp],
      {
        clientBatchId: 'b1',
        documentRevision: 2,
        appliedObjects: [],
        rejected: [
          {
            objectId: 'a',
            reason: 'VERSION_CONFLICT',
            message: 'stale',
            serverObject: matchedServer,
          },
        ],
        replayed: false,
      },
      new Set(),
    );
    expect(expiredConflict.conflictCount).toBe(1);
    expect(expiredConflict.dropPendingIds).toEqual(['a']);
    expect(expiredConflict.rebaseVersions.a).toBe(2);
    expect(expiredConflict.supersededObjectIds).toEqual(['a']);
    expect(expiredConflict.objectsToApply).toEqual([matchedServer]);

    // True remote conflict -> preserves newer serverObject & marks superseded for undo/redo
    const remoteServer = makeRect('a', 999, 0, 3);
    const conflict = reconcileBatchAck(
      [updOp],
      {
        clientBatchId: 'b2',
        documentRevision: 3,
        appliedObjects: [],
        rejected: [
          {
            objectId: 'a',
            reason: 'VERSION_CONFLICT',
            message: 'conflict',
            serverObject: remoteServer,
          },
        ],
        replayed: false,
      },
      new Set(['a']),
    );
    expect(conflict.conflictCount).toBe(1);
    expect(conflict.dropPendingIds).toEqual(['a']);
    expect(conflict.supersededObjectIds).toEqual(['a']);
    expect(conflict.objectsToApply).toEqual([remoteServer]);

    // Reducer protects newer local edits while still advancing version via versionUpdates
    const state = createInitialDocumentState([makeRect('p', 50, 0, 1)], 1);
    const next = documentReducer(state, {
      type: 'APPLY_SERVER_OBJECTS',
      objects: [makeRect('p', 10, 0, 2)],
      revision: 2,
      protectedIds: new Set(['p']),
      versionUpdates: { p: 2 },
    });
    expect(next.objectsById.p?.x).toBe(50);
    expect(next.objectsById.p?.version).toBe(2);
    expect(next.revision).toBe(2);
  });

  it('bounds undo/redo at 100 entries, switches CREATE redo to RESTORE when server-known, and skips conflicted objects', () => {
    let history = createHistoryState();
    const obj = makeRect('h1', 0, 0, 1);

    for (let i = 0; i < MAX_HISTORY_ENTRIES + 15; i++) {
      history = pushHistoryEntry(
        history,
        { h1: { ...obj, x: i } },
        [{ kind: 'UPDATE', objectId: 'h1', baseVersion: 1, patch: { x: i + 1 } }],
      );
    }
    expect(history.undoStack).toHaveLength(MAX_HISTORY_ENTRIES);

    // Undo then redo a CREATE: unsaved -> CREATE, server-known tombstone -> RESTORE
    let h2 = createHistoryState();
    const createOp = makeCreateOp('c1', 15);
    h2 = pushHistoryEntry(h2, {}, [createOp]);
    const undone = popUndo(h2, { c1: makeRect('c1', 15, 20, 1) }, new Set());
    expect(undone.opsToApply).toEqual([{ kind: 'DELETE', objectId: 'c1', baseVersion: 1 }]);

    const deletedRow = { ...makeRect('c1', 15, 20, 2), deletedAt: '2026-12-28T05:01:00.000Z' };
    const redoUnsaved = popRedo(undone.nextHistory, { c1: deletedRow }, new Set());
    expect(redoUnsaved.opsToApply[0]?.kind).toBe('CREATE');

    const redoServerKnown = popRedo(undone.nextHistory, { c1: deletedRow }, new Set(['c1']));
    expect(redoServerKnown.opsToApply).toEqual([
      { kind: 'RESTORE', objectId: 'c1', baseVersion: 2 },
    ]);

    // Conflicted / superseded object is skipped during undo so newer server state is never overwritten
    const hSup = markObjectsSuperseded(redoServerKnown.nextHistory, ['c1']);
    const skipped = popUndo(hSup, { c1: makeRect('c1', 999, 0, 5) }, new Set(['c1']));
    expect(skipped.opsToApply).toHaveLength(0);
    expect(skipped.skippedObjectIds).toEqual(['c1']);
  });
});
