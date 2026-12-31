import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { CanvasOpsAck } from '@synclayer/shared';
import express from 'express';
import { io as createClient, type Socket as ClientSocket } from 'socket.io-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as authMiddleware from '../middleware/auth.js';
import * as workspaceAuth from '../middleware/workspaceAuth.js';
import * as documentService from '../services/document.service.js';
import { createSocketServer } from '../socket/index.js';
import { AppError } from '../utils/AppError.js';
import { ACCESS_COOKIE_NAME } from '../utils/cookies.js';
import {
  DEFAULT_DRAIN_TIMEOUT_MS,
  DEFAULT_FORCED_EXIT_MS,
  classifyUnhandledRejection,
  closeHttpServerGracefully,
  closeSocketIoGracefully,
  createDrainTracker,
  createGracefulShutdownController,
} from '../utils/shutdown.js';
import { signAccessToken } from '../utils/tokens.js';

const ORIGIN = 'http://localhost:5173';
const USER_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const WS_ID = '33333333-3333-4333-8333-333333333333';
const DOC_ID = '44444444-4444-4444-8444-444444444444';
const OBJ_ID = '55555555-5555-4555-8555-555555555555';

afterEach(() => {
  vi.restoreAllMocks();
});

function createSilentLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

describe('Phase 7D.1 Graceful drain, shutdown ordering, process guards & Socket draining', () => {
  it('uses 20s drain window and 25s forced exit defaults inside Render Free 30s SIGTERM limit', () => {
    expect(DEFAULT_DRAIN_TIMEOUT_MS).toBe(20_000);
    expect(DEFAULT_FORCED_EXIT_MS).toBe(25_000);
    expect(DEFAULT_DRAIN_TIMEOUT_MS).toBeLessThan(DEFAULT_FORCED_EXIT_MS);
    expect(DEFAULT_FORCED_EXIT_MS - DEFAULT_DRAIN_TIMEOUT_MS).toBeGreaterThanOrEqual(5_000);
    expect(DEFAULT_FORCED_EXIT_MS).toBeLessThan(30_000);
  });

  it('triggers forced exit once when close/disconnect stalls past forcedExitMs and clears timer on clean exit', async () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    const exit = vi.fn();
    const log = createSilentLogger();

    let releaseDisconnect!: () => void;
    const stalledController = createGracefulShutdownController({
      httpDrain: createDrainTracker(),
      socketOpsDrain: createDrainTracker(),
      closeSocketServer: async () => {},
      closeHttpServer: async () => {},
      disconnectDatabase: () =>
        new Promise<void>((resolve) => {
          releaseDisconnect = resolve;
        }),
      drainTimeoutMs: 20,
      forcedExitMs: 60,
      logger: log,
      exit,
    });

    const p = stalledController.shutdown('SIGTERM', { exitCode: 0 });
    // Duplicate shutdown call while stalled must share the same promise.
    expect(stalledController.shutdown('SIGINT', { exitCode: 1 })).toBe(p);

    await new Promise((r) => setTimeout(r, 110));
    expect(log.error).toHaveBeenCalledWith(
      'Forced shutdown deadline reached',
      expect.objectContaining({ reason: 'SIGTERM', remainingHttp: 0, remainingOps: 0 }),
    );
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(1);

    // Late resolution after forced exit must clear timer and NEVER invoke exit a second time.
    releaseDisconnect();
    await p;
    expect(exit).toHaveBeenCalledTimes(1);
    expect(clearTimeoutSpy).toHaveBeenCalled();

    // Clean shutdown clears forcedTimer promptly without firing forced error.
    const cleanExit = vi.fn();
    const cleanLog = createSilentLogger();
    const clearCountBefore = clearTimeoutSpy.mock.calls.length;
    const cleanController = createGracefulShutdownController({
      httpDrain: createDrainTracker(),
      socketOpsDrain: createDrainTracker(),
      closeSocketServer: async () => {},
      closeHttpServer: async () => {},
      disconnectDatabase: async () => {},
      drainTimeoutMs: 20_000,
      forcedExitMs: 25_000,
      logger: cleanLog,
      exit: cleanExit,
    });
    await cleanController.shutdown('SIGTERM', { exitCode: 0 });
    expect(clearTimeoutSpy.mock.calls.length).toBeGreaterThan(clearCountBefore);
    expect(cleanLog.error).not.toHaveBeenCalled();
    expect(cleanExit).toHaveBeenCalledTimes(1);
    expect(cleanExit).toHaveBeenCalledWith(0);
  });

  it('tracks idempotent enter/release, enforces drain ordering before Prisma disconnect, and deduplicates double signals', async () => {
    const httpDrain = createDrainTracker();
    const socketOpsDrain = createDrainTracker();
    const events: string[] = [];

    const releaseHttp = httpDrain.tryEnter()!;
    const releaseOp = socketOpsDrain.tryEnter()!;
    // Calling release twice must never decrement below 0 or affect sibling counters.
    releaseHttp();
    releaseHttp();
    expect(httpDrain.getInFlightCount()).toBe(0);
    expect(socketOpsDrain.getInFlightCount()).toBe(1);

    const releaseHttp2 = httpDrain.tryEnter()!;
    const exit = vi.fn();
    const log = createSilentLogger();

    const controller = createGracefulShutdownController({
      httpDrain,
      socketOpsDrain,
      closeSocketServer: async () => {
        events.push('close_io');
      },
      closeHttpServer: async () => {
        events.push('close_http');
      },
      disconnectDatabase: async () => {
        events.push('disconnect_db');
      },
      drainTimeoutMs: 5_000,
      forcedExitMs: 6_000,
      logger: log,
      exit,
    });

    // Fire SIGTERM and SIGINT concurrently -> must execute drain/close/disconnect exactly once.
    const p1 = controller.shutdown('SIGTERM', { exitCode: 0 });
    const p2 = controller.shutdown('SIGINT', { exitCode: 1 });
    expect(p1).toBe(p2);
    expect(controller.isDraining()).toBe(true);

    // New writes arriving during drain MUST be rejected synchronously.
    expect(httpDrain.tryEnter()).toBeNull();
    expect(socketOpsDrain.tryEnter()).toBeNull();

    // Verify neither listeners nor Prisma have closed while tracked ops remain running.
    await Promise.resolve();
    await Promise.resolve();
    expect(events).toEqual([]);

    // Finish tracked HTTP write first -> still waiting on Socket op.
    events.push('http_finished');
    releaseHttp2();
    await new Promise((r) => setTimeout(r, 20));
    expect(events).toEqual(['http_finished']);

    // Finish tracked Socket op -> close_io -> close_http -> disconnect_db -> exit(0).
    events.push('socket_op_finished');
    releaseOp();
    await Promise.all([p1, p2]);

    expect(events).toEqual([
      'http_finished',
      'socket_op_finished',
      'close_io',
      'close_http',
      'disconnect_db',
    ]);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('bounds drain deadline when an operation hangs, logs unfinished counts, disconnects Prisma after deadline, and exits 1', async () => {
    const httpDrain = createDrainTracker();
    const socketOpsDrain = createDrainTracker();
    const events: string[] = [];
    const exit = vi.fn();
    const log = createSilentLogger();

    // Simulate one hung HTTP write and one hung Socket op.
    httpDrain.tryEnter();
    socketOpsDrain.tryEnter();

    const controller = createGracefulShutdownController({
      httpDrain,
      socketOpsDrain,
      closeSocketServer: async () => {
        events.push('close_io');
      },
      closeHttpServer: async () => {
        events.push('close_http');
      },
      disconnectDatabase: async () => {
        events.push('disconnect_db');
      },
      drainTimeoutMs: 40,
      forcedExitMs: 2_000,
      logger: log,
      exit,
    });

    await controller.shutdown('SIGTERM', { exitCode: 0 });
    expect(events).toEqual(['close_io', 'close_http', 'disconnect_db']);
    expect(log.warn).toHaveBeenCalledWith(
      'Drain deadline expired before all tracked operations completed',
      expect.objectContaining({ remainingHttp: 1, remainingOps: 1 }),
    );
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('classifies unhandledRejection: operational errors stay alive, programmer/unknown errors are fatal', () => {
    expect(classifyUnhandledRejection(new AppError(503, 'TEMP', 'temporary'))).toBe('operational');
    expect(
      classifyUnhandledRejection(Object.assign(new Error('reset'), { code: 'ECONNRESET' })),
    ).toBe('operational');
    expect(
      classifyUnhandledRejection(Object.assign(new Error('db down'), { code: 'P1001' })),
    ).toBe('operational');
    expect(classifyUnhandledRejection(new Error('Connection terminated unexpectedly'))).toBe(
      'operational',
    );

    expect(classifyUnhandledRejection(new TypeError('Cannot read properties of undefined'))).toBe(
      'fatal',
    );
    expect(classifyUnhandledRejection(new ReferenceError('x is not defined'))).toBe('fatal');
    expect(classifyUnhandledRejection(new Error('invariant broken'))).toBe('fatal');
    expect(classifyUnhandledRejection('non-error string')).toBe('fatal');
  });

  it('completes an already-admitted Socket.IO canvas:ops ack before closing server or disconnecting DB, while rejecting new writes and joins with SERVER_DRAINING', async () => {
    const mockUser = {
      id: USER_ID,
      email: 'drain-test@synclayer-test.local',
      name: 'Drain Tester',
      avatarUrl: null,
      bio: null,
      jobTitle: null,
      planTier: 'FREE' as const,
      emailVerifiedAt: null,
      createdAt: new Date().toISOString(),
    };

    vi.spyOn(authMiddleware, 'validateActiveSession').mockResolvedValue({
      sessionId: SESSION_ID,
      userId: USER_ID,
      expiresAt: new Date(Date.now() + 60_000),
      user: mockUser,
    });
    vi.spyOn(workspaceAuth, 'loadWorkspaceAccess').mockResolvedValue({
      workspace: {
        id: WS_ID,
        name: 'Drain Test WS',
        slug: 'drain-test-ws',
        description: null,
        coverKey: 'design-pink',
        coverUrl: null,
        visibility: 'PRIVATE',
        templateKey: null,
        ownerId: USER_ID,
        isArchived: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      role: 'OWNER',
    });

    let resolveInFlightOp!: () => void;
    let opStarted!: () => void;
    const startedPromise = new Promise<void>((r) => {
      opStarted = r;
    });
    const order: string[] = [];

    vi.spyOn(documentService, 'applyCanvasOpsBatch').mockImplementationOnce(async (_ws, _doc, _actor, _arch, batch) => {
      opStarted();
      await new Promise<void>((r) => {
        resolveInFlightOp = r;
      });
      order.push('db_op_committed');
      return {
        clientBatchId: batch.clientBatchId,
        documentRevision: 1,
        appliedObjects: [],
        rejected: [],
        replayed: false,
      };
    });

    const httpDrain = createDrainTracker();
    const socketOpsDrain = createDrainTracker();
    const app = express();
    const httpServer = http.createServer(app);
    const io = createSocketServer(httpServer, {
      drain: socketOpsDrain,
      sessionRecheckIntervalMs: 60_000,
    });

    await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', r));
    const port = (httpServer.address() as AddressInfo).port;
    const url = `http://127.0.0.1:${port}`;
    const jwt = signAccessToken({ userId: USER_ID, sessionId: SESSION_ID });

    const client: ClientSocket = createClient(url, {
      transports: ['websocket'],
      reconnection: false,
      extraHeaders: { Origin: ORIGIN, Cookie: `${ACCESS_COOKIE_NAME}=${jwt}` },
    });

    await new Promise<void>((resolve, reject) => {
      client.once('connect', resolve);
      client.once('connect_error', reject);
    });

    // Inject verified room membership directly without hitting DB for canvasDocument lookup.
    const serverSocket = Array.from(io.sockets.sockets.values())[0]!;
    serverSocket.data.joinedWorkspaces.add(WS_ID);
    serverSocket.data.joinedDocuments.set(DOC_ID, WS_ID);

    // 1. Emit op #1 (admitted before drain).
    const op1Promise = new Promise<CanvasOpsAck>((resolve) => {
      client.emit(
        'canvas:ops',
        {
          documentId: DOC_ID,
          clientBatchId: '66666666-6666-4666-8666-666666666666',
          baseRevision: 0,
          ops: [{ kind: 'DELETE', objectId: OBJ_ID, baseVersion: 1 }],
        },
        resolve,
      );
    });

    await startedPromise;
    expect(socketOpsDrain.getInFlightCount()).toBe(1);

    // 2. Begin graceful shutdown while op #1 is in flight!
    const exit = vi.fn();
    const shutdownController = createGracefulShutdownController({
      httpDrain,
      socketOpsDrain,
      closeSocketServer: async () => {
        order.push('close_io');
        await closeSocketIoGracefully(io);
      },
      closeHttpServer: async () => {
        order.push('close_http');
        await closeHttpServerGracefully(httpServer);
      },
      disconnectDatabase: async () => {
        order.push('disconnect_db');
      },
      drainTimeoutMs: 5_000,
      forcedExitMs: 6_000,
      logger: createSilentLogger(),
      exit,
    });

    const shutdownPromise = shutdownController.shutdown('SIGTERM', { exitCode: 0 });

    // 3. New canvas:ops AND workspace:join arriving during drain MUST be rejected immediately as SERVER_DRAINING.
    const op2Ack = await new Promise<CanvasOpsAck>((resolve) => {
      client.emit(
        'canvas:ops',
        {
          documentId: DOC_ID,
          clientBatchId: '77777777-7777-4777-8777-777777777777',
          baseRevision: 0,
          ops: [{ kind: 'DELETE', objectId: OBJ_ID, baseVersion: 1 }],
        },
        resolve,
      );
    });
    expect(op2Ack).toEqual({
      ok: false,
      error: 'SERVER_DRAINING',
      message: 'Server is restarting. Please retry shortly.',
      retryable: true,
    });

    const joinAck = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
      client.emit('workspace:join', { workspaceId: WS_ID, documentId: DOC_ID }, resolve);
    });
    expect(joinAck).toEqual({ ok: false, error: 'SERVER_DRAINING' });

    // 4. Verify new Socket.IO handshake is denied during drain while existing socket stays connected!
    const lateClient: ClientSocket = createClient(url, {
      transports: ['websocket'],
      reconnection: false,
      extraHeaders: { Origin: ORIGIN, Cookie: `${ACCESS_COOKIE_NAME}=${jwt}` },
    });
    await new Promise<void>((resolve) => {
      lateClient.once('connect_error', () => resolve());
      lateClient.once('connect', () => {
        lateClient.disconnect();
        resolve();
      });
    });
    expect(lateClient.connected).toBe(false);
    lateClient.disconnect();

    // 5. Neither close_io, close_http, nor disconnect_db has fired yet while op #1 runs.
    expect(order).toEqual([]);

    // 6. Complete op #1 -> client receives full ack, THEN close_io -> close_http -> disconnect_db!
    resolveInFlightOp();
    const op1Ack = await op1Promise;
    expect(op1Ack.ok).toBe(true);
    if (op1Ack.ok) expect(op1Ack.data.documentRevision).toBe(1);

    await shutdownPromise;
    client.disconnect();

    expect(order).toEqual(['db_op_committed', 'close_io', 'close_http', 'disconnect_db']);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
  });
});
