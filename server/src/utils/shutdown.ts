import type { Server as HttpServer } from 'node:http';
import { AppError } from './AppError.js';
import { logger as defaultLogger } from './logger.js';
import { emitDrainState } from './syncTelemetry.js';

// Tuned for Render Free's 30-second SIGTERM window:
// - 20s to drain already-admitted HTTP & Socket.IO operations
// - 25s hard forced-exit cap (leaves 5s for listener close + Prisma disconnect and 5s margin before SIGKILL)
export const DEFAULT_DRAIN_TIMEOUT_MS = 20_000;
export const DEFAULT_FORCED_EXIT_MS = 25_000;

export interface DrainTracker {
  isDraining(): boolean;
  getInFlightCount(): number;
  beginDrain(): void;
  /**
   * Atomically admits an operation if not draining and returns an idempotent release function.
   * Returns `null` once drain mode has started so new writes are rejected immediately.
   */
  tryEnter(): (() => void) | null;
  waitForDrain(timeoutMs: number): Promise<{ drained: boolean; remaining: number }>;
}

/**
 * Tracks active in-flight HTTP or Socket.IO operations so graceful shutdown waits for
 * already-admitted work to finish before closing listeners and disconnecting Prisma.
 */
export function createDrainTracker(): DrainTracker {
  let draining = false;
  let inFlight = 0;
  const waiters = new Set<() => void>();

  const notifyIfEmpty = () => {
    if (inFlight !== 0 || waiters.size === 0) return;
    for (const resolve of Array.from(waiters)) {
      waiters.delete(resolve);
      resolve();
    }
  };

  return {
    isDraining: () => draining,
    getInFlightCount: () => inFlight,
    beginDrain: () => {
      draining = true;
    },
    tryEnter: () => {
      if (draining) return null;
      inFlight += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        inFlight = Math.max(0, inFlight - 1);
        notifyIfEmpty();
      };
    },
    waitForDrain: (timeoutMs: number) => {
      if (inFlight === 0) {
        return Promise.resolve({ drained: true, remaining: 0 });
      }
      if (timeoutMs <= 0) {
        return Promise.resolve({ drained: false, remaining: inFlight });
      }
      return new Promise<{ drained: boolean; remaining: number }>((resolve) => {
        let settled = false;
        const finish = (drained: boolean) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          waiters.delete(onEmpty);
          resolve({ drained, remaining: inFlight });
        };
        const onEmpty = () => finish(true);
        const timer = setTimeout(() => finish(false), timeoutMs);
        timer.unref?.();
        waiters.add(onEmpty);
      });
    },
  };
}

const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
  'ENOTFOUND',
  'EAI_AGAIN',
  'P1001',
  'P1002',
  'P1008',
  'P1017',
  '57P01',
  '57P02',
  '57P03',
]);

const FATAL_ERROR_CONSTRUCTORS = [
  ReferenceError,
  TypeError,
  SyntaxError,
  RangeError,
  URIError,
  EvalError,
];

/**
 * Classifies unhandled promise rejections so programmer bugs trigger bounded shutdown
 * while known operational/transient failures are logged without killing healthy traffic.
 */
export function classifyUnhandledRejection(reason: unknown): 'fatal' | 'operational' {
  if (reason instanceof AppError) {
    return 'operational';
  }
  if (reason instanceof Error) {
    if (FATAL_ERROR_CONSTRUCTORS.some((Ctor) => reason instanceof Ctor)) {
      return 'fatal';
    }
    const code = (reason as { code?: unknown }).code;
    if (typeof code === 'string' && TRANSIENT_NETWORK_CODES.has(code)) {
      return 'operational';
    }
    if (
      /connection terminated|socket hang up|server closed|read ECONNRESET/i.test(reason.message)
    ) {
      return 'operational';
    }
  }
  return 'fatal';
}

export interface ShutdownLogger {
  info: (message: string, meta?: Record<string, unknown>) => void;
  warn: (message: string, meta?: Record<string, unknown>) => void;
  error: (message: string, meta?: Record<string, unknown>) => void;
}

export interface GracefulShutdownOptions {
  httpDrain: DrainTracker;
  socketOpsDrain: DrainTracker;
  closeSocketServer: () => Promise<void>;
  closeHttpServer: () => Promise<void>;
  disconnectDatabase: () => Promise<void>;
  drainTimeoutMs?: number;
  forcedExitMs?: number;
  logger?: ShutdownLogger;
  exit?: (code: number) => void;
}

export function closeHttpServerGracefully(httpServer: HttpServer): Promise<void> {
  return new Promise<void>((resolve) => {
    if (!httpServer.listening) {
      resolve();
      return;
    }
    httpServer.closeIdleConnections?.();
    httpServer.close((err) => {
      if (err && (err as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING') {
        defaultLogger.warn('HTTP server close reported error', { message: err.message });
      }
      resolve();
    });
  });
}

export function closeSocketIoGracefully(io: {
  close: (cb?: (err?: Error) => void) => unknown;
}): Promise<void> {
  return new Promise<void>((resolve) => {
    try {
      io.close((err) => {
        if (err && (err as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING') {
          defaultLogger.warn('Socket.IO close reported error', { message: err.message });
        }
        resolve();
      });
    } catch (err) {
      defaultLogger.warn('Socket.IO close threw', {
        message: err instanceof Error ? err.message : 'Unknown error',
      });
      resolve();
    }
  });
}

export interface ShutdownController {
  isDraining(): boolean;
  shutdown(reason: string, opts?: { exitCode?: number }): Promise<void>;
}

/**
 * Coordinates ordered, idempotent server shutdown:
 * 1. Enter drain mode synchronously on both HTTP and Socket.IO trackers (reject new writes).
 * 2. Wait up to `drainTimeoutMs` (shared deadline) for already-admitted HTTP & Socket ops.
 * 3. Close Socket.IO and HTTP listeners ONLY after tracked ops complete or deadline expires.
 * 4. Disconnect Prisma ONLY after step 3 finishes.
 * 5. Exit cleanly (or code 1 on fatal reason / forced drain expiry).
 * Note: Cannot guarantee completion if the host sends SIGKILL before `forcedExitMs`.
 */
export function createGracefulShutdownController(
  options: GracefulShutdownOptions,
): ShutdownController {
  const log = options.logger ?? defaultLogger;
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const drainTimeoutMs = options.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS;
  const forcedExitMs = options.forcedExitMs ?? DEFAULT_FORCED_EXIT_MS;

  let activePromise: Promise<void> | null = null;

  return {
    isDraining: () => options.httpDrain.isDraining() || options.socketOpsDrain.isDraining(),
    shutdown: (reason: string, opts?: { exitCode?: number }) => {
      if (activePromise) return activePromise;

      const requestedExitCode = opts?.exitCode ?? 0;
      const startedAt = Date.now();
      const deadline = startedAt + drainTimeoutMs;

      // Flip both trackers synchronously before any await so new writes are rejected immediately.
      options.httpDrain.beginDrain();
      options.socketOpsDrain.beginDrain();

      log.info('Server entering graceful drain mode', {
        reason,
        inFlightHttp: options.httpDrain.getInFlightCount(),
        inFlightOps: options.socketOpsDrain.getInFlightCount(),
        drainTimeoutMs,
        forcedExitMs,
      });
      emitDrainState(
        {
          phase: 'started',
          inFlightHttp: options.httpDrain.getInFlightCount(),
          inFlightOps: options.socketOpsDrain.getInFlightCount(),
          durationMs: 0,
        },
        'info',
        log,
      );

      let exited = false;
      const exitOnce = (code: number) => {
        if (exited) return;
        exited = true;
        exit(code);
      };

      const forcedTimer = setTimeout(() => {
        const remainingHttp = options.httpDrain.getInFlightCount();
        const remainingOps = options.socketOpsDrain.getInFlightCount();
        const elapsedMs = Date.now() - startedAt;
        log.error('Forced shutdown deadline reached', {
          reason,
          remainingHttp,
          remainingOps,
          elapsedMs,
        });
        emitDrainState(
          {
            phase: 'timeout',
            inFlightHttp: remainingHttp,
            inFlightOps: remainingOps,
            durationMs: elapsedMs,
          },
          'error',
          log,
        );
        exitOnce(1);
      }, forcedExitMs);
      forcedTimer.unref?.();

      activePromise = (async () => {
        let finalExitCode = requestedExitCode;
        try {
          const [httpResult, opsResult] = await Promise.all([
            options.httpDrain.waitForDrain(Math.max(0, deadline - Date.now())),
            options.socketOpsDrain.waitForDrain(Math.max(0, deadline - Date.now())),
          ]);

          if (!httpResult.drained || !opsResult.drained) {
            finalExitCode = 1;
            const elapsedMs = Date.now() - startedAt;
            log.warn('Drain deadline expired before all tracked operations completed', {
              reason,
              remainingHttp: httpResult.remaining,
              remainingOps: opsResult.remaining,
              elapsedMs,
            });
            emitDrainState(
              {
                phase: 'timeout',
                inFlightHttp: httpResult.remaining,
                inFlightOps: opsResult.remaining,
                durationMs: elapsedMs,
              },
              'warn',
              log,
            );
          } else {
            const elapsedMs = Date.now() - startedAt;
            log.info('All tracked operations drained cleanly', {
              reason,
              elapsedMs,
            });
            emitDrainState(
              {
                phase: 'completed',
                inFlightHttp: options.httpDrain.getInFlightCount(),
                inFlightOps: options.socketOpsDrain.getInFlightCount(),
                durationMs: elapsedMs,
              },
              'info',
              log,
            );
          }

          // Close Socket.IO & HTTP server only after tracked operations finish or bounded drain expires.
          await options.closeSocketServer();
          await options.closeHttpServer();

          // Disconnect Prisma strictly after listeners close and tracked ops finish (or deadline expires).
          await options.disconnectDatabase();

          log.info('Shutdown complete.', {
            reason,
            exitCode: finalExitCode,
            elapsedMs: Date.now() - startedAt,
          });
        } catch (err) {
          finalExitCode = 1;
          log.error('Error during graceful shutdown', {
            reason,
            message: err instanceof Error ? err.message : 'Unknown error',
          });
        } finally {
          clearTimeout(forcedTimer);
          exitOnce(finalExitCode);
        }
      })();

      return activePromise;
    },
  };
}
