import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { io as createClient, type Socket as ClientSocket } from 'socket.io-client';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CanvasOpsAck } from '@synclayer/shared';
import * as dbModule from '../config/db.js';
import * as authMiddleware from '../middleware/auth.js';
import {
  canvasOpsRateLimiter,
  consumeSharedCanvasOpsUserLimit,
  resetSharedCanvasOpsUserLimiter,
} from '../middleware/rateLimiter.js';
import {
  applyCanvasOpsBatch,
  resetReceiptCleanupCooldown,
  runBoundedExpiredReceiptCleanup,
} from '../services/document.service.js';
import { createSocketServer } from '../socket/index.js';
import {
  clearRealtimeController,
  registerRealtimeController,
  type RealtimeController,
} from '../socket/realtimeBus.js';
import { ACCESS_COOKIE_NAME } from '../utils/cookies.js';
import { sha256CanonicalBatchOps } from '../utils/canvasOps.js';
import {
  createDrainTracker,
  createGracefulShutdownController,
} from '../utils/shutdown.js';
import {
  RATE_LIMIT_TELEMETRY_COOLDOWN_MS,
  SYNC_TELEMETRY_EVENTS,
  emitBroadcastFailed,
  emitCanvasOpsCompleted,
  emitDrainState,
  emitRateLimitRejected,
  emitReceiptCleanup,
  resetTelemetryThrottles,
} from '../utils/syncTelemetry.js';
import { signAccessToken } from '../utils/tokens.js';

const WS_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '22222222-2222-4222-8222-222222222222';
const ACTOR_ID = '33333333-3333-4333-8333-333333333333';
const SESSION_ID = '44444444-4444-4444-8444-444444444444';
const BATCH_ID = '55555555-5555-4555-8555-555555555555';
const OBJ_A = '66666666-6666-4666-8666-666666666666';
const ORIGIN = 'http://localhost:5173';
const SECRET_EMAIL = 'private-user@synclayer-test.local';
const SECRET_TOKEN = 'super-secret-jwt-token-value';
const SECRET_COOKIE = 'synclayer_access=very-secret-cookie';
const SECRET_TEXT = 'Confidential whiteboard sticky note text';

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

interface CapturedLog {
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  message: string;
  meta?: Record<string, unknown>;
  raw: string;
}

function captureLoggerLines() {
  const entries: CapturedLog[] = [];
  const push = (raw: unknown) => {
    const str = String(raw);
    const parsed = JSON.parse(str) as Omit<CapturedLog, 'raw'>;
    entries.push({ ...parsed, raw: str });
  };
  const infoSpy = vi.spyOn(console, 'info').mockImplementation(push);
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(push);
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(push);
  return { entries, infoSpy, warnSpy, errorSpy };
}

function sqlText(input: unknown): string {
  if (Array.isArray(input)) return input.join('?');
  if (input && typeof input === 'object' && 'strings' in input) {
    return (input as { strings: string[] }).strings.join('?');
  }
  return String(input);
}

function makeControllerSpy(overrides?: Partial<RealtimeController>): RealtimeController {
  return {
    disconnectRevokedSessions: vi.fn(async () => {}),
    disconnectRevokedUser: vi.fn(async () => {}),
    evictUserFromWorkspace: vi.fn(async () => {}),
    notifyWorkspaceRoleChanged: vi.fn(async () => {}),
    notifyWorkspaceUpdated: vi.fn(async () => {}),
    notifyWorkspaceDeleted: vi.fn(async () => {}),
    broadcastCanvasOpsApplied: vi.fn(),
    broadcastCanvasSyncRequired: vi.fn(),
    ...overrides,
  };
}

function makeRectObjRow(overrides: Record<string, unknown> = {}) {
  const now = new Date('2026-12-30T12:00:00.000Z');
  return {
    id: OBJ_A,
    documentId: DOC_ID,
    type: 'RECT',
    x: 10,
    y: 20,
    width: 100,
    height: 80,
    rotation: 0,
    zIndex: 1,
    propsJson: { stroke: '#111837', fill: '#FCE7F3', strokeWidth: 2 },
    version: 1,
    revision: 2,
    createdById: ACTOR_ID,
    updatedById: ACTOR_ID,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  resetTelemetryThrottles();
  resetSharedCanvasOpsUserLimiter();
  resetReceiptCleanupCooldown();
});

describe('Phase 7D.4a structured sync telemetry', () => {
  it('emits all 5 approved bounded event names as valid JSON and strips prohibited keys/values', () => {
    const { entries } = captureLoggerLines();

    // Pass dirty extra fields simulating accidental leakage at runtime.
    const dirtyExtras = {
      token: SECRET_TOKEN,
      cookie: SECRET_COOKIE,
      authorization: `Bearer ${SECRET_TOKEN}`,
      password: 'not-a-real-password',
      email: SECRET_EMAIL,
      userId: ACTOR_ID,
      documentId: DOC_ID,
      workspaceId: WS_ID,
      clientBatchId: BATCH_ID,
      requestHash: 'deadbeef',
      props: { text: SECRET_TEXT },
      text: SECRET_TEXT,
    };

    emitCanvasOpsCompleted({
      transport: 'socket',
      outcome: 'applied',
      durationMs: 42.9,
      opCount: 3,
      acceptedCount: 3,
      rejectedCount: -5,
      isCompact: false,
      errorCode: 'arbitrary-uuid-leak' as never,
      ...dirtyExtras,
    } as never);

    emitBroadcastFailed({
      event: 'ops_applied',
      reason: 'emit_error',
      ...dirtyExtras,
    } as never);

    emitReceiptCleanup({
      deletedCount: 18,
      durationMs: 11,
      outcome: 'ok',
      ...dirtyExtras,
    } as never);

    expect(
      emitRateLimitRejected(
        { scope: 'user_ops', transport: 'rest', ...dirtyExtras } as never,
        undefined,
        1_000,
      ),
    ).toBe(true);

    emitDrainState(
      {
        phase: 'started',
        inFlightHttp: 2,
        inFlightOps: 1,
        durationMs: 0,
        ...dirtyExtras,
      } as never,
      'info',
    );

    expect(entries.map((e) => e.message)).toEqual([
      SYNC_TELEMETRY_EVENTS.CANVAS_OPS_COMPLETED,
      SYNC_TELEMETRY_EVENTS.BROADCAST_FAILED,
      SYNC_TELEMETRY_EVENTS.RECEIPT_CLEANUP,
      SYNC_TELEMETRY_EVENTS.RATE_LIMIT_REJECTED,
      SYNC_TELEMETRY_EVENTS.SERVER_DRAIN_STATE,
    ]);

    expect(entries[0]!.meta).toEqual({
      transport: 'socket',
      outcome: 'applied',
      durationMs: 42,
      opCount: 3,
      acceptedCount: 3,
      rejectedCount: 0,
      isCompact: false,
      errorCode: 'UNKNOWN',
    });
    expect(entries[1]!.level).toBe('error');
    expect(entries[1]!.meta).toEqual({ event: 'ops_applied', reason: 'emit_error' });
    expect(entries[2]!.meta).toEqual({ deletedCount: 18, durationMs: 11, outcome: 'ok' });
    expect(entries[3]!.level).toBe('warn');
    expect(entries[3]!.meta).toEqual({
      scope: 'user_ops',
      transport: 'rest',
      suppressedCount: 0,
    });
    expect(entries[4]!.meta).toEqual({
      phase: 'started',
      inFlightHttp: 2,
      inFlightOps: 1,
      durationMs: 0,
    });

    for (const entry of entries) {
      expect(entry.raw).not.toContain(SECRET_TOKEN);
      expect(entry.raw).not.toContain(SECRET_COOKIE);
      expect(entry.raw).not.toContain(SECRET_EMAIL);
      expect(entry.raw).not.toContain(SECRET_TEXT);
      expect(entry.raw).not.toContain('requestHash');
      expect(entry.raw).not.toContain('password');
      expect(entry.raw).not.toMatch(UUID_RE);
    }

    // Throwing sink must never propagate errors into production paths.
    const brokenSink = {
      info: () => {
        throw new Error('sink down');
      },
      warn: () => {
        throw new Error('sink down');
      },
      error: () => {
        throw new Error('sink down');
      },
    };
    expect(() =>
      emitCanvasOpsCompleted(
        {
          transport: 'rest',
          outcome: 'applied',
          durationMs: 1,
          opCount: 1,
          acceptedCount: 1,
          rejectedCount: 0,
          isCompact: false,
        },
        brokenSink,
      ),
    ).not.toThrow();
    expect(() =>
      emitBroadcastFailed({ event: 'ops_applied', reason: 'emit_error' }, brokenSink),
    ).not.toThrow();
    expect(() =>
      emitRateLimitRejected({ scope: 'cursor', transport: 'socket' }, brokenSink, 5_000),
    ).not.toThrow();
  });

  it('logs sync.canvas_ops.completed and sync.broadcast.failed without reversing committed DB writes or leaking UUIDs/content', async () => {
    const { entries } = captureLoggerLines();
    const ctrl = makeControllerSpy({
      broadcastCanvasOpsApplied: vi.fn(() => {
        throw new Error(`socket boom for ${DOC_ID} ${SECRET_EMAIL} ${SECRET_TOKEN}`);
      }),
    });
    registerRealtimeController(ctrl);

    try {
      const mockTx = {
        $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
          const q = sqlText(strings);
          if (q.includes('FROM "public"."workspaces"')) return [{ is_archived: false }];
          if (q.includes('canvas_documents')) {
            return [{ id: DOC_ID, title: SECRET_TEXT, revision: 1, grid_enabled: true }];
          }
          if (q.includes('canvas_op_batches')) return [];
          return [];
        }),
        $executeRaw: vi.fn(async () => 1),
        canvasObject: {
          findMany: vi.fn(async () => []),
          create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
            ...data,
            createdAt: new Date('2026-12-30T12:00:00.000Z'),
            updatedAt: new Date('2026-12-30T12:00:00.000Z'),
          })),
        },
        activityLog: { create: vi.fn(async () => ({})) },
      };
      vi.spyOn(dbModule, 'getPrismaClient').mockReturnValue({
        $transaction: async (fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx),
        $executeRaw: vi.fn(async () => 0),
      } as never);

      // Must resolve cleanly even though broadcast threw!
      const result = await applyCanvasOpsBatch(
        WS_ID,
        DOC_ID,
        ACTOR_ID,
        false,
        {
          clientBatchId: BATCH_ID,
          baseRevision: 1,
          ops: [
            {
              kind: 'CREATE',
              object: {
                id: OBJ_A,
                documentId: DOC_ID,
                type: 'TEXT',
                x: 0,
                y: 0,
                width: 200,
                height: 60,
                rotation: 0,
                zIndex: 1,
                props: { text: SECRET_TEXT, fontSize: 16, fill: '#111837', align: 'left' },
                version: 1,
                deletedAt: null,
              },
            },
          ],
        },
        { source: 'socket' },
      );

      expect(result.documentRevision).toBe(2);
      expect(result.appliedObjects).toHaveLength(1);
      expect(ctrl.broadcastCanvasOpsApplied).toHaveBeenCalledTimes(1);

      const completed = entries.find((e) => e.message === 'sync.canvas_ops.completed');
      const broadcastFailed = entries.find((e) => e.message === 'sync.broadcast.failed');
      expect(completed?.meta).toMatchObject({
        transport: 'socket',
        outcome: 'applied',
        opCount: 1,
        acceptedCount: 1,
        rejectedCount: 0,
        isCompact: false,
      });
      expect(typeof completed?.meta?.durationMs).toBe('number');
      expect(broadcastFailed?.level).toBe('error');
      expect(broadcastFailed?.meta).toEqual({
        event: 'ops_applied',
        reason: 'emit_error',
      });

      // Replayed batch emits outcome: 'replayed' and does not re-broadcast.
      const ops = [{ kind: 'DELETE' as const, objectId: OBJ_A, baseVersion: 1 }];
      const hash = sha256CanonicalBatchOps(ops);
      const mockReplayTx = {
        $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
          const q = sqlText(strings);
          if (q.includes('FROM "public"."workspaces"')) return [{ is_archived: false }];
          if (q.includes('canvas_documents')) {
            return [{ id: DOC_ID, title: SECRET_TEXT, revision: 2, grid_enabled: true }];
          }
          if (q.includes('canvas_op_batches')) {
            return [
              {
                request_hash: hash,
                is_expired: false,
                response_json: {
                  clientBatchId: BATCH_ID,
                  documentRevision: 2,
                  appliedObjects: [],
                  rejected: [],
                  replayed: false,
                },
              },
            ];
          }
          return [];
        }),
      };
      vi.spyOn(dbModule, 'getPrismaClient').mockReturnValue({
        $transaction: async (fn: (tx: typeof mockReplayTx) => Promise<unknown>) => fn(mockReplayTx),
        $executeRaw: vi.fn(async () => 0),
      } as never);

      await applyCanvasOpsBatch(WS_ID, DOC_ID, ACTOR_ID, false, {
        clientBatchId: BATCH_ID,
        baseRevision: 1,
        ops,
      });
      const replayEvent = entries
        .filter((e) => e.message === 'sync.canvas_ops.completed')
        .at(-1);
      expect(replayEvent?.meta).toMatchObject({
        transport: 'rest',
        outcome: 'replayed',
        acceptedCount: 0,
        rejectedCount: 0,
        isCompact: false,
      });

      // Conflict batch emits outcome: 'conflict'.
      const mockConflictTx = {
        $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
          const q = sqlText(strings);
          if (q.includes('FROM "public"."workspaces"')) return [{ is_archived: false }];
          if (q.includes('canvas_documents')) {
            return [{ id: DOC_ID, title: SECRET_TEXT, revision: 3, grid_enabled: true }];
          }
          if (q.includes('canvas_op_batches')) return [];
          return [];
        }),
        $executeRaw: vi.fn(async () => 1),
        canvasObject: {
          findFirst: vi.fn(async () => makeRectObjRow({ version: 5 })),
        },
      };
      vi.spyOn(dbModule, 'getPrismaClient').mockReturnValue({
        $transaction: async (fn: (tx: typeof mockConflictTx) => Promise<unknown>) =>
          fn(mockConflictTx),
        $executeRaw: vi.fn(async () => 0),
      } as never);

      await applyCanvasOpsBatch(WS_ID, DOC_ID, ACTOR_ID, false, {
        clientBatchId: '77777777-7777-4777-8777-777777777777',
        baseRevision: 2,
        ops,
      });
      const conflictEvent = entries
        .filter((e) => e.message === 'sync.canvas_ops.completed')
        .at(-1);
      expect(conflictEvent?.meta).toMatchObject({
        transport: 'rest',
        outcome: 'conflict',
        acceptedCount: 0,
        rejectedCount: 1,
      });

      // Zero sensitive values or UUIDs anywhere in the captured logs.
      for (const entry of entries) {
        expect(entry.raw).not.toContain(SECRET_TEXT);
        expect(entry.raw).not.toContain(SECRET_EMAIL);
        expect(entry.raw).not.toContain(SECRET_TOKEN);
        expect(entry.raw).not.toMatch(UUID_RE);
      }
    } finally {
      clearRealtimeController(ctrl);
    }
  });

  it('logs aggregate sync.receipt.cleanup counts and duration on success and error', async () => {
    const { entries } = captureLoggerLines();
    const execSpy = vi.fn(async () => 14);
    vi.spyOn(dbModule, 'getPrismaClient').mockReturnValue({ $executeRaw: execSpy } as never);

    expect(await runBoundedExpiredReceiptCleanup()).toBe(14);
    expect(entries[0]?.message).toBe('sync.receipt.cleanup');
    expect(entries[0]?.level).toBe('info');
    expect(entries[0]?.meta).toMatchObject({ deletedCount: 14, outcome: 'ok' });
    expect(typeof entries[0]?.meta?.durationMs).toBe('number');

    execSpy.mockRejectedValueOnce(new Error(`db error referencing ${DOC_ID}`));
    await expect(runBoundedExpiredReceiptCleanup()).rejects.toThrow();
    expect(entries[1]?.message).toBe('sync.receipt.cleanup');
    expect(entries[1]?.level).toBe('error');
    expect(entries[1]?.meta).toMatchObject({ deletedCount: 0, outcome: 'error' });
    expect(entries[1]?.raw).not.toMatch(UUID_RE);
  });

  it('bounds sync.rate_limit.rejected bursts and tracks REST 429 rejections without PII', async () => {
    const { entries } = captureLoggerLines();

    // 50 burst rejections inside the cooldown emit exactly 1 log.
    for (let i = 0; i < 50; i += 1) {
      emitRateLimitRejected({ scope: 'cursor', transport: 'socket' }, undefined, 10_000 + i);
    }
    const afterBurst = entries.filter((e) => e.message === 'sync.rate_limit.rejected');
    expect(afterBurst).toHaveLength(1);
    expect(afterBurst[0]?.meta).toEqual({
      scope: 'cursor',
      transport: 'socket',
      suppressedCount: 0,
    });

    // Next rejection after cooldown reports suppressedCount: 49.
    emitRateLimitRejected(
      { scope: 'cursor', transport: 'socket' },
      undefined,
      10_000 + RATE_LIMIT_TELEMETRY_COOLDOWN_MS,
    );
    const afterCooldown = entries.filter((e) => e.message === 'sync.rate_limit.rejected');
    expect(afterCooldown).toHaveLength(2);
    expect(afterCooldown[1]?.meta).toEqual({
      scope: 'cursor',
      transport: 'socket',
      suppressedCount: 49,
    });

    // REST canvasOpsRateLimiter emits user_ops/rest when saturated.
    resetTelemetryThrottles();
    const app = express();
    app.use((req, _res, next) => {
      req.auth = {
        userId: ACTOR_ID,
        sessionId: SESSION_ID,
        user: {
          id: ACTOR_ID,
          email: SECRET_EMAIL,
          name: 'Private User',
          avatarUrl: null,
          bio: null,
          jobTitle: null,
          planTier: 'FREE',
          createdAt: '2026-12-30T00:00:00.000Z',
        },
      };
      next();
    });
    app.post('/ops', canvasOpsRateLimiter, (_req, res) => {
      res.status(200).json({ ok: true });
    });

    for (let i = 0; i < 120; i += 1) {
      expect(consumeSharedCanvasOpsUserLimit(ACTOR_ID).allowed).toBe(true);
    }
    const res1 = await request(app).post('/ops').set('Cookie', SECRET_COOKIE);
    const res2 = await request(app).post('/ops').set('Cookie', SECRET_COOKIE);
    expect(res1.status).toBe(429);
    expect(res2.status).toBe(429);

    const restRateLogs = entries.filter(
      (e) => e.message === 'sync.rate_limit.rejected' && e.meta?.transport === 'rest',
    );
    expect(restRateLogs).toHaveLength(1);
    expect(restRateLogs[0]?.meta).toEqual({
      scope: 'user_ops',
      transport: 'rest',
      suppressedCount: 0,
    });
    expect(restRateLogs[0]?.raw).not.toContain(SECRET_EMAIL);
    expect(restRateLogs[0]?.raw).not.toContain(SECRET_COOKIE);
    expect(restRateLogs[0]?.raw).not.toMatch(UUID_RE);
  });

  it('emits server.drain.state for clean drain, deadline timeout, and socket canvas:ops draining rejections', async () => {
    const { entries } = captureLoggerLines();

    // 1. Clean drain: started -> completed.
    const httpDrain1 = createDrainTracker();
    const opsDrain1 = createDrainTracker();
    const relHttp = httpDrain1.tryEnter()!;
    const relOp = opsDrain1.tryEnter()!;
    const exit1 = vi.fn();
    const ctrl1 = createGracefulShutdownController({
      httpDrain: httpDrain1,
      socketOpsDrain: opsDrain1,
      closeSocketServer: async () => {},
      closeHttpServer: async () => {},
      disconnectDatabase: async () => {},
      drainTimeoutMs: 2_000,
      forcedExitMs: 3_000,
      exit: exit1,
    });
    const p = ctrl1.shutdown('SIGTERM', { exitCode: 0 });
    relHttp();
    relOp();
    await p;

    const drainLogs1 = entries.filter((e) => e.message === 'server.drain.state');
    expect(drainLogs1.map((e) => [e.level, e.meta?.phase])).toEqual([
      ['info', 'started'],
      ['info', 'completed'],
    ]);
    expect(drainLogs1[0]?.meta).toMatchObject({ inFlightHttp: 1, inFlightOps: 1, durationMs: 0 });
    expect(drainLogs1[1]?.meta).toMatchObject({ inFlightHttp: 0, inFlightOps: 0 });
    expect(typeof drainLogs1[1]?.meta?.durationMs).toBe('number');

    // 2. Drain timeout: started -> timeout (warn).
    const httpDrain2 = createDrainTracker();
    const opsDrain2 = createDrainTracker();
    httpDrain2.tryEnter();
    const exit2 = vi.fn();
    const ctrl2 = createGracefulShutdownController({
      httpDrain: httpDrain2,
      socketOpsDrain: opsDrain2,
      closeSocketServer: async () => {},
      closeHttpServer: async () => {},
      disconnectDatabase: async () => {},
      drainTimeoutMs: 25,
      forcedExitMs: 2_000,
      exit: exit2,
    });
    await ctrl2.shutdown('SIGTERM', { exitCode: 0 });

    const drainLogs2 = entries.filter((e) => e.message === 'server.drain.state').slice(2);
    expect(drainLogs2.map((e) => [e.level, e.meta?.phase])).toEqual([
      ['info', 'started'],
      ['warn', 'timeout'],
    ]);
    expect(drainLogs2[1]?.meta).toMatchObject({ inFlightHttp: 1, inFlightOps: 0 });

    // 3. Socket canvas:ops rejected while draining emits sync.canvas_ops.completed (draining).
    vi.spyOn(authMiddleware, 'validateActiveSession').mockResolvedValue({
      sessionId: SESSION_ID,
      userId: ACTOR_ID,
      expiresAt: new Date(Date.now() + 60_000),
      user: {
        id: ACTOR_ID,
        email: SECRET_EMAIL,
        name: 'Drain Tester',
        avatarUrl: null,
        bio: null,
        jobTitle: null,
        planTier: 'FREE' as const,
        createdAt: new Date().toISOString(),
      },
    });
    const socketDrain = createDrainTracker();
    const httpServer = http.createServer();
    const io = createSocketServer(httpServer, { drain: socketDrain });
    await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', r));
    const port = (httpServer.address() as AddressInfo).port;
    const jwt = signAccessToken({ userId: ACTOR_ID, sessionId: SESSION_ID });

    const client: ClientSocket = createClient(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      reconnection: false,
      extraHeaders: { Origin: ORIGIN, Cookie: `${ACCESS_COOKIE_NAME}=${jwt}` },
    });
    await new Promise<void>((resolve, reject) => {
      client.once('connect', resolve);
      client.once('connect_error', reject);
    });

    socketDrain.beginDrain();
    const ack = await new Promise<CanvasOpsAck>((resolve) => {
      client.emit(
        'canvas:ops',
        {
          documentId: DOC_ID,
          clientBatchId: BATCH_ID,
          baseRevision: 0,
          ops: [{ kind: 'DELETE', objectId: OBJ_A, baseVersion: 1 }],
        },
        resolve,
      );
    });
    expect(ack.ok).toBe(false);
    if (!ack.ok) expect(ack.error).toBe('SERVER_DRAINING');

    const drainingLog = entries.find(
      (e) => e.message === 'sync.canvas_ops.completed' && e.meta?.outcome === 'draining',
    );
    expect(drainingLog?.level).toBe('warn');
    expect(drainingLog?.meta).toEqual({
      transport: 'socket',
      outcome: 'draining',
      durationMs: 0,
      opCount: 1,
      acceptedCount: 0,
      rejectedCount: 0,
      isCompact: false,
      errorCode: 'SERVER_DRAINING',
    });
    expect(drainingLog?.raw).not.toMatch(UUID_RE);

    client.disconnect();
    await new Promise<void>((r) => io.close(() => r()));
    await new Promise<void>((r) => httpServer.close(() => r()));
  });
});
