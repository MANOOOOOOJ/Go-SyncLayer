import { logger as defaultLogger } from './logger.js';

export const SYNC_TELEMETRY_EVENTS = {
  CANVAS_OPS_COMPLETED: 'sync.canvas_ops.completed',
  BROADCAST_FAILED: 'sync.broadcast.failed',
  RECEIPT_CLEANUP: 'sync.receipt.cleanup',
  RATE_LIMIT_REJECTED: 'sync.rate_limit.rejected',
  SERVER_DRAIN_STATE: 'server.drain.state',
} as const;

export type SyncTelemetryEventName =
  (typeof SYNC_TELEMETRY_EVENTS)[keyof typeof SYNC_TELEMETRY_EVENTS];

export type TelemetryTransport = 'rest' | 'socket';
export type CanvasOpsOutcome =
  | 'applied'
  | 'replayed'
  | 'partial'
  | 'rejected'
  | 'conflict'
  | 'error'
  | 'draining';
export type CanvasOpsErrorCode =
  | 'SERVER_DRAINING'
  | 'WORKSPACE_ARCHIVED'
  | 'WORKSPACE_NOT_FOUND'
  | 'DOCUMENT_NOT_FOUND'
  | 'IDEMPOTENCY_KEY_REUSED'
  | 'FORBIDDEN'
  | 'INTERNAL_ERROR'
  | 'UNKNOWN';
export type BroadcastEventKind = 'ops_applied' | 'sync_required';
export type BroadcastFailureReason = 'emit_error' | 'oversized';
export type ReceiptCleanupOutcome = 'ok' | 'error';
export type RateLimitScope = 'user_ops' | 'doc_ops' | 'cursor' | 'stroke' | 'transform';
export type DrainPhase = 'started' | 'completed' | 'timeout';

export type TelemetryLogLevel = 'info' | 'warn' | 'error';

export interface TelemetryLogger {
  info: (message: string, meta?: Record<string, unknown>) => void;
  warn: (message: string, meta?: Record<string, unknown>) => void;
  error: (message: string, meta?: Record<string, unknown>) => void;
}

export interface CanvasOpsCompletedFields {
  transport: TelemetryTransport;
  outcome: CanvasOpsOutcome;
  durationMs: number;
  opCount: number;
  acceptedCount: number;
  rejectedCount: number;
  isCompact: boolean;
  errorCode?: CanvasOpsErrorCode;
}

export interface BroadcastFailedFields {
  event: BroadcastEventKind;
  reason: BroadcastFailureReason;
}

export interface ReceiptCleanupFields {
  deletedCount: number;
  durationMs: number;
  outcome: ReceiptCleanupOutcome;
}

export interface RateLimitRejectedFields {
  scope: RateLimitScope;
  transport: TelemetryTransport;
}

export interface DrainStateFields {
  phase: DrainPhase;
  inFlightHttp: number;
  inFlightOps: number;
  durationMs: number;
}

const VALID_TRANSPORTS = new Set<string>(['rest', 'socket']);
const VALID_CANVAS_OPS_OUTCOMES = new Set<string>([
  'applied',
  'replayed',
  'partial',
  'rejected',
  'conflict',
  'error',
  'draining',
]);
const VALID_CANVAS_OPS_ERROR_CODES = new Set<string>([
  'SERVER_DRAINING',
  'WORKSPACE_ARCHIVED',
  'WORKSPACE_NOT_FOUND',
  'DOCUMENT_NOT_FOUND',
  'IDEMPOTENCY_KEY_REUSED',
  'FORBIDDEN',
  'INTERNAL_ERROR',
  'UNKNOWN',
]);
const VALID_BROADCAST_EVENTS = new Set<string>(['ops_applied', 'sync_required']);
const VALID_BROADCAST_REASONS = new Set<string>(['emit_error', 'oversized']);
const VALID_CLEANUP_OUTCOMES = new Set<string>(['ok', 'error']);
const VALID_RATE_LIMIT_SCOPES = new Set<string>([
  'user_ops',
  'doc_ops',
  'cursor',
  'stroke',
  'transform',
]);
const VALID_DRAIN_PHASES = new Set<string>(['started', 'completed', 'timeout']);

/** Default per-(transport, scope) cooldown to keep burst rate-limit logs strictly bounded. */
export const RATE_LIMIT_TELEMETRY_COOLDOWN_MS = 1_000;

interface ThrottleBucket {
  lastEmittedAt: number;
  suppressedCount: number;
}

const rateLimitThrottles = new Map<string, ThrottleBucket>();

function toSafeCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.trunc(value));
}

function toSafeEnum<T extends string>(value: unknown, allowed: Set<string>, fallback: T): T {
  if (typeof value === 'string' && allowed.has(value)) {
    return value as T;
  }
  return fallback;
}

function writeTelemetry(
  sink: TelemetryLogger,
  level: TelemetryLogLevel,
  event: SyncTelemetryEventName,
  fields: Record<string, unknown>,
): void {
  try {
    sink[level](event, fields);
  } catch {
    // Telemetry must never disrupt committed DB writes, acknowledgements, or shutdown flow.
  }
}

export function classifyCanvasOpsErrorCode(code: unknown): CanvasOpsErrorCode {
  if (typeof code === 'string' && VALID_CANVAS_OPS_ERROR_CODES.has(code)) {
    return code as CanvasOpsErrorCode;
  }
  return 'UNKNOWN';
}

/**
 * Emits `sync.canvas_ops.completed` once at a meaningful batch boundary with strictly
 * allowlisted low-cardinality fields (zero UUIDs, payloads, cookies, tokens, or PII).
 */
export function emitCanvasOpsCompleted(
  fields: CanvasOpsCompletedFields,
  sink: TelemetryLogger = defaultLogger,
): void {
  try {
    const transport = toSafeEnum<TelemetryTransport>(fields.transport, VALID_TRANSPORTS, 'rest');
    const outcome = toSafeEnum<CanvasOpsOutcome>(
      fields.outcome,
      VALID_CANVAS_OPS_OUTCOMES,
      'error',
    );
    const meta: Record<string, unknown> = {
      transport,
      outcome,
      durationMs: toSafeCount(fields.durationMs),
      opCount: toSafeCount(fields.opCount),
      acceptedCount: toSafeCount(fields.acceptedCount),
      rejectedCount: toSafeCount(fields.rejectedCount),
      isCompact: fields.isCompact === true,
    };
    if (fields.errorCode !== undefined) {
      meta.errorCode = classifyCanvasOpsErrorCode(fields.errorCode);
    }

    const level: TelemetryLogLevel =
      outcome === 'error' ? 'error' : outcome === 'draining' ? 'warn' : 'info';
    writeTelemetry(sink, level, SYNC_TELEMETRY_EVENTS.CANVAS_OPS_COMPLETED, meta);
  } catch {
    // Never propagate telemetry formatting failures.
  }
}

/**
 * Emits `sync.broadcast.failed` when post-commit best-effort fan-out degrades or throws.
 */
export function emitBroadcastFailed(
  fields: BroadcastFailedFields,
  sink: TelemetryLogger = defaultLogger,
): void {
  try {
    const event = toSafeEnum<BroadcastEventKind>(
      fields.event,
      VALID_BROADCAST_EVENTS,
      'ops_applied',
    );
    const reason = toSafeEnum<BroadcastFailureReason>(
      fields.reason,
      VALID_BROADCAST_REASONS,
      'emit_error',
    );
    const level: TelemetryLogLevel = reason === 'oversized' ? 'warn' : 'error';
    writeTelemetry(sink, level, SYNC_TELEMETRY_EVENTS.BROADCAST_FAILED, { event, reason });
  } catch {
    // Never propagate telemetry formatting failures.
  }
}

/**
 * Emits aggregate `sync.receipt.cleanup` statistics without logging individual rows or UUIDs.
 */
export function emitReceiptCleanup(
  fields: ReceiptCleanupFields,
  sink: TelemetryLogger = defaultLogger,
): void {
  try {
    const outcome = toSafeEnum<ReceiptCleanupOutcome>(
      fields.outcome,
      VALID_CLEANUP_OUTCOMES,
      'error',
    );
    const level: TelemetryLogLevel = outcome === 'error' ? 'error' : 'info';
    writeTelemetry(sink, level, SYNC_TELEMETRY_EVENTS.RECEIPT_CLEANUP, {
      deletedCount: toSafeCount(fields.deletedCount),
      durationMs: toSafeCount(fields.durationMs),
      outcome,
    });
  } catch {
    // Never propagate telemetry formatting failures.
  }
}

/**
 * Emits throttled `sync.rate_limit.rejected` (at most 1 log per `(transport, scope)` per
 * cooldown window) so bursts remain observable without amplifying log volume.
 * Returns `true` when emitted and `false` when suppressed by the cooldown window.
 */
export function emitRateLimitRejected(
  fields: RateLimitRejectedFields,
  sink: TelemetryLogger = defaultLogger,
  nowMs = Date.now(),
  cooldownMs = RATE_LIMIT_TELEMETRY_COOLDOWN_MS,
): boolean {
  try {
    const scope = toSafeEnum<RateLimitScope>(fields.scope, VALID_RATE_LIMIT_SCOPES, 'user_ops');
    const transport = toSafeEnum<TelemetryTransport>(fields.transport, VALID_TRANSPORTS, 'socket');
    const key = `${transport}:${scope}`;
    const existing = rateLimitThrottles.get(key);

    if (existing && nowMs - existing.lastEmittedAt < cooldownMs) {
      existing.suppressedCount += 1;
      return false;
    }

    const suppressedCount = existing?.suppressedCount ?? 0;
    rateLimitThrottles.set(key, { lastEmittedAt: nowMs, suppressedCount: 0 });
    writeTelemetry(sink, 'warn', SYNC_TELEMETRY_EVENTS.RATE_LIMIT_REJECTED, {
      scope,
      transport,
      suppressedCount,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Emits `server.drain.state` for graceful drain lifecycle transitions and in-flight counts.
 */
export function emitDrainState(
  fields: DrainStateFields,
  level?: TelemetryLogLevel,
  sink: TelemetryLogger = defaultLogger,
): void {
  try {
    const phase = toSafeEnum<DrainPhase>(fields.phase, VALID_DRAIN_PHASES, 'started');
    const resolvedLevel: TelemetryLogLevel =
      level ?? (phase === 'timeout' ? 'warn' : 'info');
    writeTelemetry(sink, resolvedLevel, SYNC_TELEMETRY_EVENTS.SERVER_DRAIN_STATE, {
      phase,
      inFlightHttp: toSafeCount(fields.inFlightHttp),
      inFlightOps: toSafeCount(fields.inFlightOps),
      durationMs: toSafeCount(fields.durationMs),
    });
  } catch {
    // Never propagate telemetry formatting failures.
  }
}

export function resetTelemetryThrottles(): void {
  rateLimitThrottles.clear();
}
