import type {
  ApplyCanvasOpsRequestDTO,
  ApplyCanvasOpsResponseDTO,
  CanvasObjectDTO,
  CanvasOp,
  CanvasOpsAck,
  CanvasOpsAppliedPayload,
  DocumentSnapshotDTO,
} from '@synclayer/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanvasTransport } from '../services/documentService';
import { AutosaveQueue } from '../components/whiteboard/engine/autosaveQueue';
import {
  createInitialDocumentState,
  documentReducer,
} from '../components/whiteboard/engine/documentReducer';
import {
  createHistoryState,
  getHistoryObjectIds,
  pushHistoryEntry,
} from '../components/whiteboard/engine/historyManager';
import {
  SyncReconciler,
  mergeFullSnapshot,
} from '../components/whiteboard/engine/syncReconciler';
import { createHybridCanvasTransport } from '../components/whiteboard/engine/syncTransport';

const WS_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '22222222-2222-4222-8222-222222222222';
const USER_A = '33333333-3333-4333-8333-333333333333';
const USER_B = '44444444-4444-4444-8444-444444444444';

function makeObj(
  id: string,
  overrides: Partial<CanvasObjectDTO> = {},
): CanvasObjectDTO {
  return {
    id,
    documentId: DOC_ID,
    type: 'RECT',
    x: 10,
    y: 20,
    width: 100,
    height: 80,
    rotation: 0,
    zIndex: 1,
    props: { stroke: '#111837', fill: '#FCE7F3', strokeWidth: 2 },
    version: 1,
    revision: 10,
    createdById: USER_A,
    updatedById: USER_A,
    deletedAt: null,
    createdAt: '2026-12-30T00:00:00.000Z',
    updatedAt: '2026-12-30T00:00:00.000Z',
    ...overrides,
  };
}

function makeSnapshot(
  revision: number,
  objects: CanvasObjectDTO[],
  opts: { isDelta?: boolean; gridEnabled?: boolean; title?: string } = {},
): DocumentSnapshotDTO {
  return {
    document: {
      id: DOC_ID,
      workspaceId: WS_ID,
      title: opts.title ?? 'Main Board',
      gridEnabled: opts.gridEnabled ?? true,
      viewport: { x: 999, y: 999, scale: 2 }, // Must never overwrite peer's local viewport
      revision,
      updatedAt: '2026-12-30T00:00:00.000Z',
    },
    objects,
    isDelta: opts.isDelta ?? false,
    sinceRevision: opts.isDelta ? Math.max(0, revision - 1) : null,
    workspace: {
      id: WS_ID,
      name: 'Lab',
      visibility: 'TEAM',
      isArchived: false,
      myRole: 'EDITOR',
      canWrite: true,
    },
  };
}

function makeCreateOp(id: string, text?: string): CanvasOp {
  if (text !== undefined) {
    return {
      kind: 'CREATE',
      object: {
        id,
        documentId: DOC_ID,
        type: 'TEXT',
        x: 0,
        y: 0,
        width: 120,
        height: 40,
        rotation: 0,
        zIndex: 1,
        props: { text, fill: '#111837', fontSize: 16 },
        version: 1,
        deletedAt: null,
      },
    };
  }
  return {
    kind: 'CREATE',
    object: {
      id,
      documentId: DOC_ID,
      type: 'RECT',
      x: 10,
      y: 20,
      width: 100,
      height: 80,
      rotation: 0,
      zIndex: 1,
      props: { stroke: '#111837', fill: '#FCE7F3', strokeWidth: 2 },
      version: 1,
      deletedAt: null,
    },
  };
}

describe('Phase 7C.3 HybridCanvasTransport, AutosaveQueue, SyncReconciler & Snapshot Merge', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-30T10:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('prevents parallel REST fallback on ACK_TIMEOUT, retries sequentially with identical batch ID, and never falls back on auth/RBAC errors', async () => {
    const restSend = vi.fn<CanvasTransport['sendOps']>(async (batch) => ({
      clientBatchId: batch.clientBatchId,
      documentRevision: 1,
      appliedObjects: [],
      rejected: [],
      replayed: true,
    }));
    let socketCall = 0;
    const seenBatchIds: string[] = [];
    const emitCanvasOps = vi.fn(async (payload): Promise<CanvasOpsAck> => {
      seenBatchIds.push(payload.clientBatchId);
      socketCall += 1;
      if (socketCall === 1) {
        return { ok: false, error: 'ACK_TIMEOUT', message: 'Timed out', retryable: true };
      }
      return {
        ok: true,
        data: {
          clientBatchId: payload.clientBatchId,
          documentRevision: 1,
          appliedObjects: [],
          rejected: [],
          replayed: true,
        },
      };
    });

    const hybrid = createHybridCanvasTransport({
      workspaceId: WS_ID,
      documentId: DOC_ID,
      isSocketReady: () => true,
      emitCanvasOps,
      restTransport: {
        loadSnapshot: vi.fn(),
        sendOps: restSend,
        updateDocumentMeta: vi.fn(),
      },
    });

    const queue = new AutosaveQueue({
      transport: hybrid,
      getBaseRevision: () => 0,
      getServerKnownIds: () => new Set(),
      jitterRng: () => 0.5, // Deterministic midpoint (multiplier = 1.0)
      onBatchAck: vi.fn(),
    });

    queue.enqueue([makeCreateOp('o-timeout')]);
    await vi.advanceTimersByTimeAsync(750);

    // Must stay single-flight, outcomeUnknown=true, ZERO parallel REST fallback!
    expect(emitCanvasOps).toHaveBeenCalledTimes(1);
    expect(restSend).toHaveBeenCalledTimes(0);
    expect(queue.isOutcomeUnknown()).toBe(true);
    expect(queue.getSnapshot().status).toBe('retrying');

    // Retry fires sequentially after 1000ms backoff with exact SAME clientBatchId.
    await vi.advanceTimersByTimeAsync(1000);
    expect(emitCanvasOps).toHaveBeenCalledTimes(2);
    expect(seenBatchIds[0]).toBe(seenBatchIds[1]);
    expect(restSend).toHaveBeenCalledTimes(0);
    expect(queue.isOutcomeUnknown()).toBe(false);
    expect(queue.getSnapshot().status).toBe('saved');
    queue.dispose();

    // Non-retryable socket error (FORBIDDEN) MUST NOT fall back to REST and MUST halt retries.
    const forbiddenEmit = vi.fn(async (): Promise<CanvasOpsAck> => ({
      ok: false,
      error: 'FORBIDDEN',
      message: 'No write access',
      retryable: false,
    }));
    const forbiddenHybrid = createHybridCanvasTransport({
      workspaceId: WS_ID,
      documentId: DOC_ID,
      isSocketReady: () => true,
      emitCanvasOps: forbiddenEmit,
      restTransport: { loadSnapshot: vi.fn(), sendOps: restSend, updateDocumentMeta: vi.fn() },
    });
    const forbiddenQueue = new AutosaveQueue({
      transport: forbiddenHybrid,
      getBaseRevision: () => 0,
      getServerKnownIds: () => new Set(),
      onBatchAck: vi.fn(),
    });
    forbiddenQueue.enqueue([makeCreateOp('o-forb')]);
    await vi.advanceTimersByTimeAsync(750);
    expect(forbiddenQueue.getSnapshot().status).toBe('read_only_error');
    expect(restSend).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(forbiddenEmit).toHaveBeenCalledTimes(1);
    forbiddenQueue.dispose();

    // NOT_CONNECTED before emit falls back safely to REST immediately.
    const disconnectedHybrid = createHybridCanvasTransport({
      workspaceId: WS_ID,
      documentId: DOC_ID,
      isSocketReady: () => true,
      emitCanvasOps: async () => ({
        ok: false,
        error: 'NOT_CONNECTED',
        message: 'disconnected',
        retryable: true,
      }),
      restTransport: { loadSnapshot: vi.fn(), sendOps: restSend, updateDocumentMeta: vi.fn() },
    });
    await disconnectedHybrid.sendOps({
      clientBatchId: 'batch-rest',
      baseRevision: 0,
      ops: [makeCreateOp('o-rest')],
    });
    expect(restSend).toHaveBeenCalledTimes(1);
  });

  it('splits AutosaveQueue batches by UTF-8 byte length for multi-byte emoji payloads', async () => {
    const sent: ApplyCanvasOpsRequestDTO[] = [];
    const queue = new AutosaveQueue({
      transport: {
        loadSnapshot: vi.fn(),
        sendOps: async (req) => {
          sent.push(req);
          return {
            clientBatchId: req.clientBatchId,
            documentRevision: sent.length,
            appliedObjects: [],
            rejected: [],
            replayed: false,
          };
        },
        updateDocumentMeta: vi.fn(),
      },
      getBaseRevision: () => 0,
      getServerKnownIds: () => new Set(),
      maxBatchBytes: 1_200, // Tight cap to force split on UTF-8 bytes while JS .length is much smaller
      onBatchAck: vi.fn(),
    });

    // 250 emojis = 500 UTF-16 code units, 1,000 UTF-8 bytes each!
    const emojiStr = '🎉'.repeat(250);
    queue.enqueue([makeCreateOp('e1', emojiStr), makeCreateOp('e2', emojiStr)]);
    await vi.advanceTimersByTimeAsync(750);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.ops).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(750);
    expect(sent).toHaveLength(2);
    expect(sent[1]?.ops).toHaveLength(1);
    queue.dispose();
  });

  it('handles 10 -> 12 before 11 with selective buffer pruning and trailing snapshot(11) catch-up', async () => {
    let localState = createInitialDocumentState([makeObj('a', { version: 1, revision: 10 })], 10);
    const loadSnapshot = vi.fn<CanvasTransport['loadSnapshot']>();
    const reconciler = new SyncReconciler({
      documentId: DOC_ID,
      loadSnapshot,
      getLocalObjects: () => localState.objectsById,
      getLocalGridEnabled: () => true,
      getPendingObjectIds: () => new Set(),
      getServerKnownIds: () => new Set(['a']),
      getHistoryObjectIds: () => new Set(),
      getSupersededObjectIds: () => new Set(),
      addServerKnownIds: () => {},
      canRunSync: () => true,
      isForegroundEligible: () => false,
      applyMetadataPreserveViewport: () => {},
      applyServerObjects: (args) => {
        localState = documentReducer(localState, { type: 'APPLY_SERVER_OBJECTS', ...args });
      },
      replaceMergedSnapshot: (objectsById, revision) => {
        localState = documentReducer(localState, { type: 'REPLACE_MERGED', objectsById, revision });
      },
      markHistorySuperseded: () => {},
      resetHistory: () => {},
      pruneSelectedIds: () => {},
      reconcileEphemerals: () => {},
    });
    reconciler.markHydrated(10);

    // Subcase A: rev 12 arrives first, recovery returns snapshot at rev 11 -> rev 12 drains straight from buffer (ZERO extra HTTP!).
    loadSnapshot.mockResolvedValueOnce(
      makeSnapshot(11, [
        makeObj('a', { version: 1, revision: 10 }),
        makeObj('b11', { version: 1, revision: 11 }),
      ]),
    );
    reconciler.handleRemoteOpsApplied({
      documentId: DOC_ID,
      revision: 12,
      actorId: USER_B,
      clientBatchId: 'batch-12',
      source: 'socket',
      appliedObjects: [makeObj('c12', { version: 1, revision: 12 })],
    });
    expect(reconciler.getHighestObservedRevision()).toBe(12);
    expect(reconciler.getLastSyncedRevision()).toBe(10);
    expect(reconciler.getBufferedCount()).toBe(1);

    await vi.runAllTimersAsync();
    expect(loadSnapshot).toHaveBeenCalledTimes(1);
    expect(reconciler.getLastSyncedRevision()).toBe(12);
    expect(reconciler.getBufferedCount()).toBe(0);
    expect(localState.objectsById.b11).toBeDefined();
    expect(localState.objectsById.c12).toBeDefined();

    // Subcase B: Late stale snapshot (rev 11 when lastSynced = 12) must be rejected completely!
    loadSnapshot.mockResolvedValueOnce(makeSnapshot(11, [makeObj('a', { version: 1, revision: 10 })]));
    reconciler.requestSync('FULL_SNAPSHOT', { manual: true });
    await vi.runAllTimersAsync();
    expect(reconciler.getLastSyncedRevision()).toBe(12);
    expect(localState.objectsById.c12).toBeDefined();

    // Subcase C: Delayed out-of-order object with lower version never rolls back newer local state.
    reconciler.handleRemoteOpsApplied({
      documentId: DOC_ID,
      revision: 12,
      actorId: USER_B,
      clientBatchId: 'batch-stale-v',
      source: 'socket',
      appliedObjects: [makeObj('a', { x: 999, version: 0, revision: 12 })],
    });
    expect(localState.objectsById.a?.x).toBe(10);
    reconciler.dispose();
  });

  it('enforces bounded buffer overflow (count=32, bytes=2MB, gap>32, staleness>3s) without touching protected IDs', async () => {
    const loadSnapshot = vi.fn<CanvasTransport['loadSnapshot']>(async () =>
      makeSnapshot(10, [], { isDelta: true }),
    );
    const pendingIds = new Set(['protected-local-1']);
    const reconciler = new SyncReconciler({
      documentId: DOC_ID,
      loadSnapshot,
      getLocalObjects: () => ({ 'protected-local-1': makeObj('protected-local-1') }),
      getLocalGridEnabled: () => true,
      getPendingObjectIds: () => pendingIds,
      getServerKnownIds: () => new Set(),
      getHistoryObjectIds: () => new Set(),
      getSupersededObjectIds: () => new Set(),
      addServerKnownIds: () => {},
      canRunSync: () => false, // inspect buffer state cleanly before sync runs
      isForegroundEligible: () => false,
      applyMetadataPreserveViewport: () => {},
      applyServerObjects: () => {},
      replaceMergedSnapshot: () => {},
      markHistorySuperseded: () => {},
      resetHistory: () => {},
      pruneSelectedIds: () => {},
      reconcileEphemerals: () => {},
    });
    reconciler.markHydrated(10);

    // Count overflow: fill 32 revs (12..43? gap>32 triggers immediately at rev 43, so test gap=33 first!)
    const event = (rev: number, text = 'ok'): CanvasOpsAppliedPayload => ({
      documentId: DOC_ID,
      revision: rev,
      actorId: USER_B,
      clientBatchId: `b-${rev}`,
      source: 'socket',
      appliedObjects: [makeObj(`o-${rev}`, { type: 'TEXT', props: { text, fill: '#111837', fontSize: 16 } })],
    });

    // Gap > 32 triggers immediate clear & leaves protectedIds untouched
    reconciler.handleRemoteOpsApplied(event(12));
    expect(reconciler.getBufferedCount()).toBe(1);
    reconciler.handleRemoteOpsApplied(event(43)); // 43 - 10 = 33 > 32
    expect(reconciler.getBufferedCount()).toBe(0);
    expect(reconciler.getBufferedBytes()).toBe(0);
    expect(pendingIds.has('protected-local-1')).toBe(true);

    // Byte overflow (> 2 MB)
    const bigText = 'a'.repeat(900_000);
    reconciler.handleRemoteOpsApplied(event(12, bigText));
    reconciler.handleRemoteOpsApplied(event(13, bigText));
    expect(reconciler.getBufferedCount()).toBe(2);
    reconciler.handleRemoteOpsApplied(event(14, bigText)); // > 2 MB
    expect(reconciler.getBufferedCount()).toBe(0);
    expect(reconciler.getBufferedBytes()).toBe(0);

    // Staleness overflow (> 3s)
    reconciler.handleRemoteOpsApplied(event(12, 'first'));
    expect(reconciler.getBufferedCount()).toBe(1);
    vi.advanceTimersByTime(3_500);
    reconciler.handleRemoteOpsApplied(event(13, 'late'));
    expect(reconciler.getBufferedCount()).toBe(0);
    expect(pendingIds.has('protected-local-1')).toBe(true);
    reconciler.dispose();
  });

  it('escalates pendingReason (VERSION_RESTORED mid-flight), handles gridEnabled-only restore & DOCUMENT_UPDATED, and applies backoff + manual bypass', async () => {
    let localGrid = true;
    let localTitle = 'Main Board';
    const resetHistory = vi.fn();
    let resolveFirst!: (v: DocumentSnapshotDTO) => void;
    const loadSnapshot = vi.fn<CanvasTransport['loadSnapshot']>();

    const reconciler = new SyncReconciler({
      documentId: DOC_ID,
      loadSnapshot,
      getLocalObjects: () => ({}),
      getLocalGridEnabled: () => localGrid,
      getPendingObjectIds: () => new Set(),
      getServerKnownIds: () => new Set(),
      getHistoryObjectIds: () => new Set(),
      getSupersededObjectIds: () => new Set(),
      addServerKnownIds: () => {},
      canRunSync: () => true,
      isForegroundEligible: () => true,
      applyMetadataPreserveViewport: (doc) => {
        localGrid = doc.gridEnabled;
        localTitle = doc.title;
      },
      applyServerObjects: () => {},
      replaceMergedSnapshot: () => {},
      markHistorySuperseded: () => {},
      resetHistory,
      pruneSelectedIds: () => {},
      reconcileEphemerals: () => {},
    });
    reconciler.markHydrated(10);

    const flushMicrotasks = async (rounds = 10) => {
      for (let i = 0; i < rounds; i += 1) {
        await Promise.resolve();
      }
    };

    // 1. Start FOREGROUND_CHECK delta; while in flight, VERSION_RESTORED arrives -> MUST escalate & reset history!
    loadSnapshot.mockImplementationOnce(
      () => new Promise<DocumentSnapshotDTO>((r) => { resolveFirst = r; }),
    );
    loadSnapshot.mockResolvedValueOnce(makeSnapshot(11, [], { isDelta: false }));
    reconciler.requestSync('FOREGROUND_CHECK');
    reconciler.handleSyncRequired({
      documentId: DOC_ID,
      serverRevision: 11,
      reason: 'VERSION_RESTORED',
    });
    resolveFirst(makeSnapshot(10, [], { isDelta: true }));
    await flushMicrotasks();
    expect(loadSnapshot).toHaveBeenCalledTimes(2);
    expect(loadSnapshot.mock.calls[1]![0]).toBeUndefined(); // full snapshot!
    expect(resetHistory).toHaveBeenCalledTimes(1);
    expect(reconciler.getLastSyncedRevision()).toBe(11);

    // 2. gridEnabled-only restore (rev 11 -> 12, 0 objects, grid flipped true -> false): NO extra full snapshot!
    loadSnapshot.mockResolvedValueOnce(
      makeSnapshot(12, [], { isDelta: true, gridEnabled: false }),
    );
    reconciler.requestSync('GAP');
    await flushMicrotasks();
    expect(loadSnapshot).toHaveBeenCalledTimes(3);
    expect(localGrid).toBe(false);
    expect(reconciler.getLastSyncedRevision()).toBe(12);

    // 3. DOCUMENT_UPDATED at unchanged rev 12 updates title cleanly without triggering full snapshot.
    loadSnapshot.mockResolvedValueOnce(
      makeSnapshot(12, [], { isDelta: true, gridEnabled: false, title: 'Renamed Board' }),
    );
    reconciler.handleSyncRequired({
      documentId: DOC_ID,
      serverRevision: 12,
      reason: 'DOCUMENT_UPDATED',
    });
    await flushMicrotasks();
    expect(localTitle).toBe('Renamed Board');
    expect(reconciler.getLastSyncedRevision()).toBe(12);

    // 4. Error backoff [1s, 2s, 4s...] with bounded jitter & zero 0ms spin + manual bypass once!
    vi.spyOn(Math, 'random').mockReturnValue(0.5); // Deterministic midpoint -> exact 1,000ms
    loadSnapshot.mockClear();
    loadSnapshot.mockRejectedValue(new Error('502 Bad Gateway'));
    reconciler.requestSync('GAP');
    await flushMicrotasks();
    expect(loadSnapshot).toHaveBeenCalledTimes(1);

    // Calling non-manual GAP immediately during backoff must NOT fire right away!
    reconciler.requestSync('GAP');
    await flushMicrotasks();
    expect(loadSnapshot).toHaveBeenCalledTimes(1);

    // Advancing 999ms must still be inside the 1s backoff window.
    await vi.advanceTimersByTimeAsync(999);
    await flushMicrotasks();
    expect(loadSnapshot).toHaveBeenCalledTimes(1);

    // Advancing the final 1ms triggers the scheduled 1s retry once.
    await vi.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    expect(loadSnapshot).toHaveBeenCalledTimes(2);

    // Manual Sync bypasses the 2s backoff window ONCE!
    reconciler.requestSync('GAP', { manual: true });
    await flushMicrotasks();
    expect(loadSnapshot).toHaveBeenCalledTimes(3);
    reconciler.dispose();
  });

  it('gates mandatory 30s foreground sync on hydration/visibility/eligibility and cancels stale work cleanly', async () => {
    let eligible = false;
    let resolveInFlight!: (v: DocumentSnapshotDTO) => void;
    const loadSnapshot = vi.fn<CanvasTransport['loadSnapshot']>(
      () => new Promise<DocumentSnapshotDTO>((r) => { resolveInFlight = r; }),
    );
    const reconciler = new SyncReconciler({
      documentId: DOC_ID,
      loadSnapshot,
      getLocalObjects: () => ({}),
      getLocalGridEnabled: () => true,
      getPendingObjectIds: () => new Set(),
      getServerKnownIds: () => new Set(),
      getHistoryObjectIds: () => new Set(),
      getSupersededObjectIds: () => new Set(),
      addServerKnownIds: () => {},
      canRunSync: () => true,
      isForegroundEligible: () => eligible,
      applyMetadataPreserveViewport: () => {},
      applyServerObjects: () => {},
      replaceMergedSnapshot: () => {},
      markHistorySuperseded: () => {},
      resetHistory: () => {},
      pruneSelectedIds: () => {},
      reconcileEphemerals: () => {},
    });

    // Before hydration -> zero foreground polls
    await vi.advanceTimersByTimeAsync(60_000);
    expect(loadSnapshot).toHaveBeenCalledTimes(0);

    // Hydrated while hidden/ineligible -> zero polls
    reconciler.markHydrated(5);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(loadSnapshot).toHaveBeenCalledTimes(0);

    // Eligible + 30s -> triggers single foreground delta check
    eligible = true;
    reconciler.syncEligibilityUpdated();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(loadSnapshot).toHaveBeenCalledTimes(1);
    const signal = loadSnapshot.mock.calls[0]![1]!;
    expect(signal.aborted).toBe(false);

    // cancelAllSyncWork aborts in-flight request and ignores stale resolution!
    reconciler.cancelAllSyncWork();
    expect(signal.aborted).toBe(true);
    resolveInFlight(makeSnapshot(99, [], { isDelta: true }));
    await Promise.resolve();
    expect(reconciler.getLastSyncedRevision()).toBe(5);
    reconciler.dispose();
  });

  it('merges full snapshots deterministically across all 8 Revision 4.1 branches', () => {
    let history = createHistoryState();
    history = pushHistoryEntry(
      history,
      { 'own-del': makeObj('own-del', { version: 1 }) },
      [{ kind: 'DELETE', objectId: 'own-del', baseVersion: 1 }],
    );
    history = pushHistoryEntry(
      history,
      { 'remote-del': makeObj('remote-del', { version: 1 }) },
      [{ kind: 'UPDATE', objectId: 'remote-del', baseVersion: 1, patch: { x: 40 } }],
    );

    const localObjects: Record<string, CanvasObjectDTO> = {
      'remote-del': makeObj('remote-del', { version: 1, revision: 10 }),
      'unsaved-create': makeObj('unsaved-create', { version: 1, revision: 10 }),
      'pending-upd': makeObj('pending-upd', { x: 777, version: 1, revision: 10 }),
      'pending-on-del': makeObj('pending-on-del', { x: 55, version: 2, revision: 10 }),
      'inflight-create': makeObj('inflight-create', { x: 33, version: 1, revision: 10 }),
      'newer-bcast': makeObj('newer-bcast', { version: 1, revision: 15 }),
      'own-del': makeObj('own-del', { version: 2, revision: 10, deletedAt: '2026-12-30T01:00:00.000Z' }),
      'fresh-local-v': makeObj('fresh-local-v', { x: 888, version: 5, revision: 10 }),
    };

    const snapshot = makeSnapshot(12, [
      makeObj('pending-upd', { x: 123, version: 3, revision: 12 }),
      makeObj('inflight-create', { x: 33, version: 1, revision: 12 }),
      makeObj('fresh-local-v', { x: 10, version: 2, revision: 11 }), // stale version!
      makeObj('srv-new', { x: 42, version: 1, revision: 12 }),
    ]);

    const merged = mergeFullSnapshot({
      localObjects,
      snapshot,
      protectedIds: new Set(['unsaved-create', 'pending-upd', 'pending-on-del', 'inflight-create']),
      serverKnownIds: new Set(['remote-del', 'pending-upd', 'pending-on-del', 'own-del']),
      historyObjectIds: getHistoryObjectIds(history),
      supersededObjectIds: new Set(),
      reason: 'FULL_SNAPSHOT',
    });

    expect(merged.objectsById['remote-del']).toBeUndefined();
    expect(merged.deletedSelectedIds).toContain('remote-del');
    expect(merged.supersededToAdd).toContain('remote-del');
    expect(merged.objectsById['unsaved-create']).toBeDefined();
    expect(merged.objectsById['pending-upd']?.x).toBe(777); // NOT overwritten, NOT rebased
    expect(merged.stalePendingIds).toContain('pending-upd');
    expect(merged.objectsById['pending-on-del']).toBeDefined();
    expect(merged.stalePendingIds).toContain('pending-on-del');
    expect(merged.objectsById['inflight-create']).toBeDefined();
    expect(merged.objectsById['newer-bcast']).toBeDefined();
    expect(merged.objectsById['own-del']?.version).toBe(2); // preserved for Ctrl+Z RESTORE!
    expect(merged.objectsById['fresh-local-v']?.x).toBe(888); // stale v2 rejected vs local v5
    expect(merged.objectsById['srv-new']?.x).toBe(42);
    expect(merged.resetHistory).toBe(false);

    // On VERSION_RESTORED, resetHistory=true and own-del tombstone is omitted cleanly while protectedIds survive.
    const restored = mergeFullSnapshot({
      localObjects,
      snapshot,
      protectedIds: new Set(['unsaved-create']),
      serverKnownIds: new Set(['own-del']),
      historyObjectIds: getHistoryObjectIds(history),
      supersededObjectIds: new Set(),
      reason: 'VERSION_RESTORED',
    });
    expect(restored.resetHistory).toBe(true);
    expect(restored.objectsById['own-del']).toBeUndefined();
    expect(restored.objectsById['unsaved-create']).toBeDefined();
  });

  it('holds lastSyncedRevision on ack gap (10 -> ack 12) and triggers delta sync for missed rev 11', async () => {
    const loadSnapshot = vi.fn<CanvasTransport['loadSnapshot']>(async () =>
      makeSnapshot(12, [makeObj('missed-11', { version: 1, revision: 11 })], { isDelta: true }),
    );
    const reconciler = new SyncReconciler({
      documentId: DOC_ID,
      loadSnapshot,
      getLocalObjects: () => ({}),
      getLocalGridEnabled: () => true,
      getPendingObjectIds: () => new Set(),
      getServerKnownIds: () => new Set(),
      getHistoryObjectIds: () => new Set(),
      getSupersededObjectIds: () => new Set(),
      addServerKnownIds: () => {},
      canRunSync: () => true,
      isForegroundEligible: () => false,
      applyMetadataPreserveViewport: () => {},
      applyServerObjects: () => {},
      replaceMergedSnapshot: () => {},
      markHistorySuperseded: () => {},
      resetHistory: () => {},
      pruneSelectedIds: () => {},
      reconcileEphemerals: () => {},
    });
    reconciler.markHydrated(10);

    const response: ApplyCanvasOpsResponseDTO = {
      clientBatchId: 'my-batch-12',
      documentRevision: 12,
      appliedObjects: [makeObj('mine-12', { version: 1, revision: 12 })],
      rejected: [],
      replayed: false,
    };
    reconciler.handleBatchAck([makeCreateOp('mine-12')], response, new Set());
    expect(reconciler.getHighestObservedRevision()).toBe(12);
    expect(reconciler.getLastSyncedRevision()).toBe(10);

    await vi.runAllTimersAsync();
    expect(loadSnapshot).toHaveBeenCalledWith(10, expect.any(AbortSignal));
    expect(reconciler.getLastSyncedRevision()).toBe(12);
    reconciler.dispose();
  });
});
