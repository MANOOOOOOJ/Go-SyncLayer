import {
  SYNC_LIMITS,
  type CanvasObjectDTO,
  type CanvasOp,
  type CanvasOpsAck,
} from '@synclayer/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AutosaveQueue,
  buildBoardRecoverySnapshot,
  computeJitteredBackoffMs,
} from '../components/whiteboard/engine/autosaveQueue';
import { createHybridCanvasTransport } from '../components/whiteboard/engine/syncTransport';
import { ApiClientError } from '../services/api';
import * as apiModule from '../services/api';
import { SocketService } from '../services/socketService';
import {
  TAB_SYNC_CHANNEL_NAME,
  parseTabSyncMessage,
  postTabSyncMessage,
  subscribeTabSyncMessages,
} from '../utils/tabSyncChannel';

const WS_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '22222222-2222-4222-8222-222222222222';
const OBJ_ID = '33333333-3333-4333-8333-333333333333';

function makeCreateOp(id = OBJ_ID): CanvasOp {
  return {
    kind: 'CREATE',
    object: {
      id,
      documentId: DOC_ID,
      type: 'RECT',
      x: 10,
      y: 20,
      width: 120,
      height: 80,
      rotation: 0,
      zIndex: 1,
      props: { stroke: '#111837', fill: '#FCE7F3', strokeWidth: 2 },
      version: 1,
      deletedAt: null,
    },
  };
}

// Lightweight fake BroadcastChannel for jsdom tests.
class FakeBroadcastChannel {
  static channels = new Map<string, Set<FakeBroadcastChannel>>();
  readonly name: string;
  private listeners = new Set<(event: MessageEvent) => void>();

  constructor(name: string) {
    this.name = name;
    let group = FakeBroadcastChannel.channels.get(name);
    if (!group) {
      group = new Set();
      FakeBroadcastChannel.channels.set(name, group);
    }
    group.add(this);
  }

  postMessage(data: unknown): void {
    const group = FakeBroadcastChannel.channels.get(this.name);
    if (!group) return;
    for (const peer of group) {
      if (peer === this) continue;
      for (const listener of peer.listeners) {
        listener({ data } as MessageEvent);
      }
    }
  }

  addEventListener(_type: string, listener: (event: MessageEvent) => void): void {
    this.listeners.add(listener);
  }

  removeEventListener(_type: string, listener: (event: MessageEvent) => void): void {
    this.listeners.delete(listener);
  }

  close(): void {
    FakeBroadcastChannel.channels.get(this.name)?.delete(this);
  }
}

// Controllable mock Socket.IO client instance to exercise SocketService recovery paths.
function makeFakeSocket() {
  const handlers = new Map<string, Array<(...args: unknown[]) => void>>();
  const ioHandlers = new Map<string, Array<(...args: unknown[]) => void>>();
  const sock = {
    connected: false,
    active: false,
    connect: vi.fn(() => {
      sock.connected = true;
      sock.active = true;
      for (const h of handlers.get('connect') ?? []) h();
    }),
    disconnect: vi.fn(() => {
      sock.connected = false;
      sock.active = false;
    }),
    emit: vi.fn((_event: string, _payload: unknown, _ack?: (res: CanvasOpsAck) => void) => {}),
    on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
    }),
    off: vi.fn(),
    io: {
      on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
        const list = ioHandlers.get(event) ?? [];
        list.push(handler);
        ioHandlers.set(event, list);
      }),
    },
    trigger(event: string, ...args: unknown[]) {
      if (event === 'disconnect') sock.connected = false;
      for (const h of handlers.get(event) ?? []) h(...args);
    },
    triggerIo(event: string, ...args: unknown[]) {
      for (const h of ioHandlers.get(event) ?? []) h(...args);
    },
  };
  return sock;
}

const mockIo = vi.fn();
vi.mock('socket.io-client', () => ({
  io: (...args: unknown[]) => mockIo(...args),
}));

describe('Phase 7D.3 SocketResilience, SERVER_DRAINING, jitter, BroadcastChannel & recovery export', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-30T15:00:00.000Z'));
    mockIo.mockReset();
    FakeBroadcastChannel.channels.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('exports the approved Phase 7D.3 shared resilience constants', () => {
    expect(SYNC_LIMITS.CANVAS_OPS_ACK_TIMEOUT_MS).toBe(35_000);
    expect(SYNC_LIMITS.SYNC_RETRY_JITTER_FACTOR).toBe(0.25);
    expect(SYNC_LIMITS.OFFLINE_REFRESH_THRESHOLD_MS).toBe(10 * 60 * 1000);
    expect(SYNC_LIMITS.OUTCOME_UNKNOWN_WARN_MS).toBe(60_000);
    expect(SYNC_LIMITS.MAX_RECONNECT_ATTEMPTS).toBe(8);
  });

  it('uses fixed 35s ACK timeout on hybrid transport and SocketService, and settles mid-ack disconnect as ACK_TIMEOUT', async () => {
    const fakeSock = makeFakeSocket();
    mockIo.mockReturnValue(fakeSock);

    const svc = new SocketService();
    svc.connect();
    await vi.advanceTimersByTimeAsync(10);
    expect(mockIo).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({
        reconnectionAttempts: 8,
        randomizationFactor: 0.5,
      }),
    );

    // Hybrid transport defaults to fixed 35_000 ms regardless of small payload size.
    const seenTimeouts: Array<number | undefined> = [];
    const hybrid = createHybridCanvasTransport({
      workspaceId: WS_ID,
      documentId: DOC_ID,
      isSocketReady: () => true,
      emitCanvasOps: async (_payload, timeoutMs) => {
        seenTimeouts.push(timeoutMs);
        return {
          ok: true,
          data: {
            clientBatchId: 'batch-1',
            documentRevision: 1,
            appliedObjects: [],
            rejected: [],
            replayed: false,
          },
        };
      },
      restTransport: {
        loadSnapshot: vi.fn(),
        sendOps: vi.fn(),
        updateDocumentMeta: vi.fn(),
      },
    });
    await hybrid.sendOps({
      clientBatchId: 'batch-1',
      baseRevision: 0,
      ops: [makeCreateOp()],
    });
    expect(seenTimeouts).toEqual([35_000]);

    // Verify SocketService default ACK timeout equals SYNC_LIMITS.CANVAS_OPS_ACK_TIMEOUT_MS (35s)
    // without importing Zod into the main entry chunk.
    fakeSock.emit.mockImplementationOnce(() => {});
    const defaultTimeoutPromise = svc.emitCanvasOps({
      documentId: DOC_ID,
      clientBatchId: 'batch-default-timeout',
      baseRevision: 0,
      ops: [makeCreateOp()],
    });
    let defaultTimeoutSettled = false;
    void defaultTimeoutPromise.then(() => {
      defaultTimeoutSettled = true;
    });
    await vi.advanceTimersByTimeAsync(SYNC_LIMITS.CANVAS_OPS_ACK_TIMEOUT_MS - 1);
    expect(defaultTimeoutSettled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const defaultTimeoutAck = await defaultTimeoutPromise;
    expect(defaultTimeoutAck.ok).toBe(false);
    if (!defaultTimeoutAck.ok) expect(defaultTimeoutAck.error).toBe('ACK_TIMEOUT');

    // Disconnect mid-ack settles immediately as ACK_TIMEOUT (not stalled 35s).
    const ackPromise = svc.emitCanvasOps({
      documentId: DOC_ID,
      clientBatchId: 'batch-drop',
      baseRevision: 0,
      ops: [makeCreateOp()],
    });
    fakeSock.trigger('disconnect', 'transport close');
    const ack = await ackPromise;
    expect(ack).toEqual({
      ok: false,
      error: 'ACK_TIMEOUT',
      message: 'Connection lost while awaiting server confirmation.',
      retryable: true,
    });
    expect(svc.getState()).toBe('reconnecting');

    // Transient connect_error while retrying keeps state='reconnecting' (no false 'error' flash).
    fakeSock.trigger('connect_error', new Error('xhr poll error'));
    expect(svc.getState()).toBe('reconnecting');

    // Reconnect exhaustion flips to 'error', then resumeIfNeeded() recovers cleanly.
    fakeSock.triggerIo('reconnect_failed');
    expect(svc.getState()).toBe('error');
    svc.resumeIfNeeded();
    await vi.advanceTimersByTimeAsync(10);
    expect(svc.getState()).toBe('connected');

    // io server disconnect + >10m offline triggers single-flight refresh before reconnecting.
    const refreshSpy = vi.spyOn(apiModule, 'runSingleFlightRefresh').mockResolvedValueOnce(true);
    fakeSock.trigger('disconnect', 'io server disconnect');
    expect(svc.getState()).toBe('reconnecting');
    vi.advanceTimersByTime(SYNC_LIMITS.OFFLINE_REFRESH_THRESHOLD_MS + 1_000);
    svc.resumeIfNeeded();
    await vi.advanceTimersByTimeAsync(10);
    expect(refreshSpy).toHaveBeenCalledTimes(1);
    expect(svc.getState()).toBe('connected');

    // Failed refresh after >10m offline invalidates auth cleanly.
    const onAuthInvalid = vi.fn();
    svc.setAuthInvalidatedHandler(onAuthInvalid);
    vi.spyOn(apiModule, 'runSingleFlightRefresh').mockResolvedValueOnce(false);
    fakeSock.trigger('disconnect', 'io server disconnect');
    vi.advanceTimersByTime(SYNC_LIMITS.OFFLINE_REFRESH_THRESHOLD_MS + 1_000);
    svc.resumeIfNeeded();
    await vi.advanceTimersByTimeAsync(10);
    expect(svc.getState()).toBe('auth_error');
    expect(onAuthInvalid).toHaveBeenCalledWith('ACCESS_TOKEN_EXPIRED');

    svc.disconnect();
  });

  it('distinguishes SERVER_DRAINING (outcomeUnknown=false) from ACK_TIMEOUT (outcomeUnknown=true) with sequential same-batch retries and no REST fallback', async () => {
    const restSend = vi.fn();
    const seenBatchIds: string[] = [];
    let attempt = 0;

    const hybrid = createHybridCanvasTransport({
      workspaceId: WS_ID,
      documentId: DOC_ID,
      isSocketReady: () => true,
      emitCanvasOps: async (payload): Promise<CanvasOpsAck> => {
        seenBatchIds.push(payload.clientBatchId);
        attempt += 1;
        if (attempt === 1) {
          return {
            ok: false,
            error: 'SERVER_DRAINING',
            message: 'Server is restarting.',
            retryable: true,
          };
        }
        if (attempt === 2) {
          return {
            ok: false,
            error: 'ACK_TIMEOUT',
            message: 'Timed out.',
            retryable: true,
          };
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
      },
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
      jitterRng: () => 0.5, // Exact base delays for deterministic assertion
      onBatchAck: vi.fn(),
    });

    queue.enqueue([makeCreateOp()]);
    await vi.advanceTimersByTimeAsync(750);

    // Attempt 1: SERVER_DRAINING -> outcomeUnknown MUST be false, zero REST fallback!
    expect(restSend).not.toHaveBeenCalled();
    expect(queue.isOutcomeUnknown()).toBe(false);
    expect(queue.getSnapshot().outcomeUnknownSince).toBeNull();
    expect(queue.getSnapshot().lastErrorCode).toBe('SERVER_DRAINING');
    expect(queue.getSnapshot().status).toBe('retrying');

    // Attempt 2 (1s later, same batchId): ACK_TIMEOUT -> outcomeUnknown MUST become true!
    await vi.advanceTimersByTimeAsync(1_000);
    expect(attempt).toBe(2);
    expect(queue.isOutcomeUnknown()).toBe(true);
    expect(queue.getSnapshot().outcomeUnknownSince).not.toBeNull();
    expect(queue.getSnapshot().lastErrorCode).toBe('ACK_TIMEOUT');
    expect(restSend).not.toHaveBeenCalled();

    // Attempt 3 (2s later, same batchId): succeeds -> clears outcomeUnknown & saves cleanly.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(attempt).toBe(3);
    expect(seenBatchIds[0]).toBe(seenBatchIds[1]);
    expect(seenBatchIds[1]).toBe(seenBatchIds[2]);
    expect(queue.isOutcomeUnknown()).toBe(false);
    expect(queue.getSnapshot().outcomeUnknownSince).toBeNull();
    expect(queue.getSnapshot().status).toBe('saved');

    queue.dispose();
  });

  it('applies bounded jitter, preserves edits across offline/online & IDEMPOTENCY_KEY_REUSED, and prevents concurrent sends', async () => {
    expect(computeJitteredBackoffMs(1_000, 0.25, () => 0)).toBe(750);
    expect(computeJitteredBackoffMs(1_000, 0.25, () => 0.5)).toBe(1_000);
    expect(computeJitteredBackoffMs(1_000, 0.25, () => 0.9999)).toBe(1_250);
    expect(computeJitteredBackoffMs(50, 0.25, () => 0)).toBe(100);

    // Offline -> online keeps exact same batch ID & stops wasted retries while offline.
    let resolveSend!: () => void;
    const sendSpy = vi.fn(async (batch: { clientBatchId: string }) => {
      await new Promise<void>((r) => {
        resolveSend = r;
      });
      return {
        clientBatchId: batch.clientBatchId,
        documentRevision: 1,
        appliedObjects: [],
        rejected: [],
        replayed: false,
      };
    });
    const queue = new AutosaveQueue({
      transport: {
        loadSnapshot: vi.fn(),
        sendOps: sendSpy,
        updateDocumentMeta: vi.fn(),
      },
      getBaseRevision: () => 0,
      getServerKnownIds: () => new Set(),
      jitterRng: () => 0.5,
      onBatchAck: vi.fn(),
    });

    queue.enqueue([makeCreateOp()]);
    queue.handleOffline();
    expect(queue.getSnapshot().status).toBe('offline');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sendSpy).not.toHaveBeenCalled();

    // Online triggers single-flight send; calling flushNow() concurrently must NOT double-send.
    queue.handleOnline();
    void queue.flushNow();
    expect(sendSpy).toHaveBeenCalledTimes(1);
    resolveSend();
    await vi.advanceTimersByTimeAsync(10);
    expect(queue.getSnapshot().status).toBe('saved');
    queue.dispose();

    // IDEMPOTENCY_KEY_REUSED (REST 409) halts with status='error' and NEVER drops pending ops or inFlightBatch.
    const reuseQueue = new AutosaveQueue({
      transport: {
        loadSnapshot: vi.fn(),
        sendOps: async () => {
          throw new ApiClientError(409, 'IDEMPOTENCY_KEY_REUSED', 'Key reused');
        },
        updateDocumentMeta: vi.fn(),
      },
      getBaseRevision: () => 0,
      getServerKnownIds: () => new Set(),
      onBatchAck: vi.fn(),
    });
    reuseQueue.enqueue([makeCreateOp()]);
    await vi.advanceTimersByTimeAsync(750);
    expect(reuseQueue.getSnapshot().status).toBe('error');
    expect(reuseQueue.getSnapshot().lastErrorCode).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(reuseQueue.getRecoveryPayload().inFlightBatch?.ops).toHaveLength(1);
    reuseQueue.dispose();
  });

  it('validates strictly advisory BroadcastChannel messages and excludes secrets from recovery JSON snapshots', () => {
    expect(parseTabSyncMessage({ type: 'LOGOUT' })).toEqual({ type: 'LOGOUT' });
    expect(parseTabSyncMessage({ type: 'SESSION_REVOKED' })).toEqual({ type: 'SESSION_REVOKED' });
    expect(parseTabSyncMessage({ type: 'WORKSPACE_ARCHIVED', workspaceId: WS_ID })).toEqual({
      type: 'WORKSPACE_ARCHIVED',
      workspaceId: WS_ID,
    });

    // Reject extra keys, invalid UUIDs, forged auth/canvas payloads.
    expect(parseTabSyncMessage({ type: 'LOGOUT', token: 'secret' })).toBeNull();
    expect(parseTabSyncMessage({ type: 'WORKSPACE_ARCHIVED', workspaceId: 'not-a-uuid' })).toBeNull();
    expect(parseTabSyncMessage({ type: 'CANVAS_OPS', ops: [] })).toBeNull();
    expect(parseTabSyncMessage({ type: 'SET_ROLE', role: 'OWNER' })).toBeNull();

    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
    const received: unknown[] = [];
    const unsub = subscribeTabSyncMessages((m) => received.push(m));
    postTabSyncMessage({ type: 'WORKSPACE_ARCHIVED', workspaceId: WS_ID });
    expect(received).toEqual([{ type: 'WORKSPACE_ARCHIVED', workspaceId: WS_ID }]);

    // Malformed message posted directly on channel is ignored.
    const raw = new FakeBroadcastChannel(TAB_SYNC_CHANNEL_NAME);
    raw.postMessage({ type: 'LOGOUT', userId: 'spoofed' });
    expect(received).toHaveLength(1);
    raw.close();
    unsub();

    // Recovery export snapshot contains board data only (zero auth/cookie/email fields).
    const obj: CanvasObjectDTO = {
      id: OBJ_ID,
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
      revision: 3,
      createdById: null,
      updatedById: null,
      deletedAt: null,
      updatedAt: '2026-12-30T15:00:00.000Z',
    };
    const backup = buildBoardRecoverySnapshot({
      workspaceId: WS_ID,
      documentId: DOC_ID,
      boardTitle: 'Design Board',
      revision: 3,
      gridEnabled: true,
      objects: [obj],
      pendingOps: [makeCreateOp()],
      inFlightBatch: null,
    });
    const keys = Object.keys(backup).sort();
    expect(keys).toEqual([
      'boardTitle',
      'documentId',
      'exportedAt',
      'format',
      'gridEnabled',
      'inFlightBatch',
      'objects',
      'revision',
      'schemaVersion',
      'unsavedPendingOps',
      'workspaceId',
    ]);
    const serialized = JSON.stringify(backup);
    expect(serialized).not.toMatch(/cookie|token|password|email|authorization/i);
  });
});
