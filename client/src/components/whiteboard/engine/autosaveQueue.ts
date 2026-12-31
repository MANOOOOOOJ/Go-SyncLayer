import {
  SYNC_LIMITS,
  getUtf8ByteLength,
  type ApplyCanvasOpsRequestDTO,
  type ApplyCanvasOpsResponseDTO,
  type CanvasObjectDTO,
  type CanvasOp,
} from '@synclayer/shared';

export interface BoardRecoverySnapshot {
  format: 'synclayer-board-recovery';
  schemaVersion: 1;
  exportedAt: string;
  workspaceId: string;
  documentId: string;
  boardTitle: string;
  revision: number;
  gridEnabled: boolean;
  objects: CanvasObjectDTO[];
  unsavedPendingOps: CanvasOp[];
  inFlightBatch: ApplyCanvasOpsRequestDTO | null;
}

/**
 * Builds a portable, strictly board-only recovery snapshot JSON object.
 * Deliberately excludes cookies, tokens, emails, user profiles, and credentials.
 */
export function buildBoardRecoverySnapshot(input: {
  workspaceId: string;
  documentId: string;
  boardTitle: string;
  revision: number;
  gridEnabled: boolean;
  objects: readonly CanvasObjectDTO[];
  pendingOps: readonly CanvasOp[];
  inFlightBatch: ApplyCanvasOpsRequestDTO | null;
}): BoardRecoverySnapshot {
  return {
    format: 'synclayer-board-recovery',
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    workspaceId: input.workspaceId,
    documentId: input.documentId,
    boardTitle: input.boardTitle,
    revision: input.revision,
    gridEnabled: input.gridEnabled,
    objects: input.objects.slice(),
    unsavedPendingOps: input.pendingOps.slice(),
    inFlightBatch: input.inFlightBatch
      ? {
          clientBatchId: input.inFlightBatch.clientBatchId,
          baseRevision: input.inFlightBatch.baseRevision,
          ops: input.inFlightBatch.ops.slice(),
        }
      : null,
  };
}
import { ApiClientError } from '../../../services/api';
import type { CanvasTransport } from '../../../services/documentService';
import { CanvasTransportError } from './syncTransport';

export type SaveStatus =
  | 'saved'
  | 'pending'
  | 'saving'
  | 'retrying'
  | 'offline'
  | 'auth_error'
  | 'read_only_error'
  | 'error';

export interface QueueSnapshot {
  status: SaveStatus;
  pendingCount: number;
  inFlightCount: number;
  retryAttempt: number;
  lastError: string | null;
  lastErrorCode: string | null;
  lastSavedAt: string | null;
  hasUnsaved: boolean;
  outcomeUnknown: boolean;
  outcomeUnknownSince: number | null;
}

export interface AutosaveQueueOptions {
  transport: CanvasTransport;
  getBaseRevision: () => number;
  getServerKnownIds: () => ReadonlySet<string>;
  debounceMs?: number;
  maxWaitMs?: number;
  maxOpsPerBatch?: number;
  maxBatchBytes?: number;
  /** Optional RNG injection (`[0, 1)`) for deterministic jitter tests. */
  jitterRng?: () => number;
  onStatusChange?: (snapshot: QueueSnapshot) => void;
  onBatchAck: (sentOps: CanvasOp[], response: ApplyCanvasOpsResponseDTO, remainingPendingIds: Set<string>) => void;
  onFatalError?: (status: SaveStatus, message: string, batch: ApplyCanvasOpsRequestDTO) => void;
}

const BACKOFF_MS = SYNC_LIMITS.SYNC_RETRY_BACKOFF_MS;

export function computeJitteredBackoffMs(
  baseMs: number,
  factor: number = SYNC_LIMITS.SYNC_RETRY_JITTER_FACTOR,
  rng: () => number = Math.random,
): number {
  const clamped = Math.max(0, Math.min(0.999999, rng()));
  const multiplier = 1 - factor + clamped * (2 * factor);
  return Math.max(100, Math.round(baseMs * multiplier));
}

function makeBatchId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        const v = c === 'x' ? r : (r & 0x3) | 0x8;
        return v.toString(16);
      });
}

function getOpTargetId(op: CanvasOp): string {
  return op.kind === 'CREATE' ? op.object.id : op.objectId;
}

/**
 * Coalesces sequential pending ops per object ID before flushing to minimize DB writes
 * while preserving exact ordering and server-known tombstone semantics.
 */
export function coalescePendingOps(
  queue: CanvasOp[],
  incoming: readonly CanvasOp[],
  serverKnownIds: ReadonlySet<string>,
): CanvasOp[] {
  // O(N + M) index map avoids quadratic backward scans when pasting/grouping hundreds of objects.
  const slots: Array<CanvasOp | null> = queue.slice();
  const lastIndexById = new Map<string, number>();
  for (let i = 0; i < slots.length; i += 1) {
    const item = slots[i];
    if (item) lastIndexById.set(getOpTargetId(item), i);
  }

  for (const op of incoming) {
    const id = getOpTargetId(op);
    const lastIdx = lastIndexById.get(id) ?? -1;

    if (lastIdx === -1) {
      lastIndexById.set(id, slots.length);
      slots.push(op);
      continue;
    }

    const prev = slots[lastIdx];
    if (!prev) {
      lastIndexById.set(id, slots.length);
      slots.push(op);
      continue;
    }

    if (prev.kind === 'CREATE' && op.kind === 'UPDATE') {
      const mergedObj = {
        ...prev.object,
        ...op.patch,
      };
      slots[lastIdx] = { kind: 'CREATE', object: mergedObj as typeof prev.object };
      continue;
    }

    if (prev.kind === 'CREATE' && op.kind === 'DELETE') {
      if (!serverKnownIds.has(id)) {
        slots[lastIdx] = null;
        lastIndexById.delete(id);
        continue;
      }
      lastIndexById.set(id, slots.length);
      slots.push(op);
      continue;
    }

    if (prev.kind === 'UPDATE' && op.kind === 'UPDATE') {
      slots[lastIdx] = {
        kind: 'UPDATE',
        objectId: id,
        baseVersion: prev.baseVersion,
        patch: { ...prev.patch, ...op.patch },
      };
      continue;
    }

    if (prev.kind === 'DELETE' && op.kind === 'RESTORE') {
      slots[lastIdx] = null;
      lastIndexById.delete(id);
      continue;
    }

    if (prev.kind === 'UPDATE' && op.kind === 'DELETE') {
      slots[lastIdx] = {
        kind: 'DELETE',
        objectId: id,
        baseVersion: prev.baseVersion,
      };
      continue;
    }

    lastIndexById.set(id, slots.length);
    slots.push(op);
  }

  const next: CanvasOp[] = [];
  for (const item of slots) {
    if (item !== null) next.push(item);
  }
  return next;
}

/**
 * Single-flight sequential CanvasOp autosave queue using:
 * - 750ms debounce + 2000ms max wait + 100-op batch cap
 * - Stable `clientBatchId` across transient retries (hits same-process LRU cache when warm)
 * - No blind retries on 401 / 403 / 409 / 400 — preserves local edits cleanly
 * - Disposal guard preventing stale responses from contaminating switched documents
 */
export class AutosaveQueue {
  private readonly transport: CanvasTransport;
  private readonly getBaseRevision: () => number;
  private readonly getServerKnownIds: () => ReadonlySet<string>;
  private readonly debounceMs: number;
  private readonly maxWaitMs: number;
  private readonly maxOpsPerBatch: number;
  private readonly maxBatchBytes: number;
  private readonly jitterRng: () => number;
  private readonly onStatusChange?: (snapshot: QueueSnapshot) => void;
  private readonly onBatchAck: AutosaveQueueOptions['onBatchAck'];
  private readonly onFatalError?: AutosaveQueueOptions['onFatalError'];

  private pendingOps: CanvasOp[] = [];
  private inFlightBatch: ApplyCanvasOpsRequestDTO | null = null;
  private outcomeUnknown = false;
  private outcomeUnknownSince: number | null = null;
  private isSending = false;
  private disposed = false;

  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private maxWaitTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  private status: SaveStatus = 'saved';
  private retryAttempt = 0;
  private lastError: string | null = null;
  private lastErrorCode: string | null = null;
  private lastSavedAt: string | null = null;

  constructor(options: AutosaveQueueOptions) {
    this.transport = options.transport;
    this.getBaseRevision = options.getBaseRevision;
    this.getServerKnownIds = options.getServerKnownIds;
    this.debounceMs = options.debounceMs ?? SYNC_LIMITS.DB_FLUSH_DEBOUNCE_MS;
    this.maxWaitMs = options.maxWaitMs ?? SYNC_LIMITS.DB_FLUSH_MAX_WAIT_MS;
    this.maxOpsPerBatch = options.maxOpsPerBatch ?? SYNC_LIMITS.MAX_OPS_PER_BATCH;
    this.maxBatchBytes = options.maxBatchBytes ?? 512_000;
    this.jitterRng = options.jitterRng ?? Math.random;
    this.onStatusChange = options.onStatusChange;
    this.onBatchAck = options.onBatchAck;
    this.onFatalError = options.onFatalError;
  }

  getSnapshot(): QueueSnapshot {
    const inFlightCount = this.inFlightBatch?.ops.length ?? 0;
    return {
      status: this.status,
      pendingCount: this.pendingOps.length,
      inFlightCount,
      retryAttempt: this.retryAttempt,
      lastError: this.lastError,
      lastErrorCode: this.lastErrorCode,
      lastSavedAt: this.lastSavedAt,
      hasUnsaved: this.pendingOps.length > 0 || inFlightCount > 0,
      outcomeUnknown: this.outcomeUnknown,
      outcomeUnknownSince: this.outcomeUnknownSince,
    };
  }

  /** Returns pure board operation recovery data (never credentials, tokens, or emails). */
  getRecoveryPayload(): {
    pendingOps: CanvasOp[];
    inFlightBatch: ApplyCanvasOpsRequestDTO | null;
  } {
    return {
      pendingOps: this.pendingOps.slice(),
      inFlightBatch: this.inFlightBatch
        ? { ...this.inFlightBatch, ops: this.inFlightBatch.ops.slice() }
        : null,
    };
  }

  getPendingObjectIds(): Set<string> {
    const ids = new Set<string>();
    for (const op of this.pendingOps) ids.add(getOpTargetId(op));
    if (this.inFlightBatch) {
      for (const op of this.inFlightBatch.ops) ids.add(getOpTargetId(op));
    }
    return ids;
  }

  getInFlightBatchId(): string | null {
    return this.inFlightBatch?.clientBatchId ?? null;
  }

  isOutcomeUnknown(): boolean {
    return this.outcomeUnknown;
  }

  enqueue(ops: readonly CanvasOp[]): void {
    if (this.disposed || ops.length === 0) return;

    this.pendingOps = coalescePendingOps(this.pendingOps, ops, this.getServerKnownIds());

    if (this.pendingOps.length === 0 && !this.inFlightBatch) {
      this.clearFlushTimers();
      this.setStatus('saved', null);
      return;
    }

    if (this.status === 'saved' || this.status === 'pending') {
      this.setStatus('pending', null);
    } else {
      this.emitStatus();
    }

    // Do not auto-restart timers while halted on auth/permission/offline retry.
    if (
      this.status === 'auth_error' ||
      this.status === 'read_only_error' ||
      this.status === 'error' ||
      this.status === 'offline' ||
      this.retryTimer !== null
    ) {
      return;
    }

    this.scheduleFlush();
  }

  rebasePendingVersions(versionMap: Record<string, number>): void {
    if (this.pendingOps.length === 0) return;
    this.pendingOps = this.pendingOps.map((op) => {
      if (op.kind === 'CREATE') return op;
      const nextVer = versionMap[op.objectId];
      if (nextVer === undefined) return op;
      return { ...op, baseVersion: nextVer };
    });
  }

  dropPendingForObjects(objectIds: readonly string[]): void {
    if (objectIds.length === 0 || this.pendingOps.length === 0) return;
    const dropSet = new Set(objectIds);
    this.pendingOps = this.pendingOps.filter((op) => !dropSet.has(getOpTargetId(op)));
    if (this.pendingOps.length === 0 && !this.inFlightBatch) {
      this.clearFlushTimers();
      this.setStatus('saved', null);
    } else {
      this.emitStatus();
    }
  }

  async flushNow(): Promise<void> {
    if (this.disposed) return;
    this.clearFlushTimers();
    this.clearRetryTimer();
    if (this.isSending) return;

    if (!this.inFlightBatch) {
      const nextBatch = this.popNextBatch();
      if (!nextBatch) {
        this.setStatus('saved', null);
        return;
      }
      this.inFlightBatch = nextBatch;
    }

    await this.sendCurrentBatch();
  }

  retryManual(): void {
    if (this.disposed) return;
    this.retryAttempt = 0;
    this.lastError = null;
    void this.flushNow();
  }

  handleOffline(): void {
    if (this.disposed) return;
    this.clearFlushTimers();
    this.clearRetryTimer();
    if (this.pendingOps.length > 0 || this.inFlightBatch) {
      this.setStatus(
        'offline',
        'Offline — edits kept locally and will retry when reconnected.',
        'OFFLINE',
      );
    }
  }

  handleOnline(): void {
    if (this.disposed) return;
    if (this.status === 'offline' || this.status === 'retrying') {
      this.retryAttempt = 0;
      if (this.pendingOps.length > 0 || this.inFlightBatch) {
        void this.flushNow();
      } else {
        this.setStatus('saved', null);
      }
    }
  }

  /**
   * Best-effort pagehide/visibilitychange flush. Returns false if unsaved data remains too large.
   */
  flushKeepalive(): boolean {
    if (this.disposed || !this.transport.sendOpsKeepalive) return true;
    const batch = this.inFlightBatch ?? this.popNextBatch();
    if (!batch) return true;
    this.inFlightBatch = batch;
    return this.transport.sendOpsKeepalive(batch);
  }

  dispose(): void {
    this.disposed = true;
    this.clearFlushTimers();
    this.clearRetryTimer();
  }

  private scheduleFlush(): void {
    if (this.debounceTimer !== null) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.flushNow();
    }, this.debounceMs);

    if (this.maxWaitTimer === null) {
      this.maxWaitTimer = setTimeout(() => {
        this.maxWaitTimer = null;
        void this.flushNow();
      }, this.maxWaitMs);
    }
  }

  private popNextBatch(): ApplyCanvasOpsRequestDTO | null {
    if (this.pendingOps.length === 0) return null;

    const batchOps: CanvasOp[] = [];
    let approxBytes = 128;

    while (this.pendingOps.length > 0 && batchOps.length < this.maxOpsPerBatch) {
      const candidate = this.pendingOps[0]!;
      const candidateBytes = getUtf8ByteLength(JSON.stringify(candidate)) + 2;
      if (batchOps.length > 0 && approxBytes + candidateBytes > this.maxBatchBytes) {
        break;
      }
      batchOps.push(this.pendingOps.shift()!);
      approxBytes += candidateBytes;
    }

    return {
      clientBatchId: makeBatchId(),
      baseRevision: this.getBaseRevision(),
      ops: batchOps,
    };
  }

  private async sendCurrentBatch(): Promise<void> {
    const batch = this.inFlightBatch;
    if (!batch || this.disposed) return;

    this.isSending = true;
    this.setStatus(this.retryAttempt > 0 ? 'retrying' : 'saving', this.lastError);

    try {
      const response = await this.transport.sendOps(batch);
      if (this.disposed) return;

      this.inFlightBatch = null;
      this.outcomeUnknown = false;
      this.outcomeUnknownSince = null;
      this.isSending = false;
      this.retryAttempt = 0;
      this.lastError = null;
      this.lastErrorCode = null;
      this.lastSavedAt = new Date().toISOString();

      const remainingIds = new Set(this.pendingOps.map(getOpTargetId));
      this.onBatchAck(batch.ops, response, remainingIds);

      if (this.pendingOps.length > 0) {
        this.setStatus('pending', null);
        this.scheduleFlush();
      } else {
        this.setStatus('saved', null);
      }
    } catch (err) {
      if (this.disposed) return;
      this.isSending = false;
      let isServerDraining = false;

      if (err instanceof CanvasTransportError) {
        if (!err.retryable) {
          this.outcomeUnknown = false;
          this.outcomeUnknownSince = null;
          if (err.code === 'SESSION_REVOKED') {
            this.setStatus(
              'auth_error',
              'Session expired. Sign in again to save your edits.',
              err.code,
            );
            this.onFatalError?.('auth_error', err.message, batch);
            return;
          }
          if (err.code === 'IDEMPOTENCY_KEY_REUSED') {
            const msg =
              'A pending batch conflicted with a reused batch ID. Sync the latest board or download a local backup.';
            this.setStatus('error', msg, err.code);
            this.onFatalError?.('error', msg, batch);
            return;
          }
          if (
            err.code === 'FORBIDDEN' ||
            err.code === 'WORKSPACE_ARCHIVED' ||
            err.code === 'WORKSPACE_NOT_FOUND'
          ) {
            this.setStatus(
              'read_only_error',
              err.code === 'WORKSPACE_ARCHIVED'
                ? 'Workspace was archived. Local edits are preserved on screen only.'
                : 'Editing permission changed. Local edits cannot be saved.',
              err.code,
            );
            this.onFatalError?.('read_only_error', err.message, batch);
            return;
          }
          this.setStatus(
            'error',
            err.message || 'Server rejected an invalid edit batch.',
            err.code,
          );
          this.onFatalError?.('error', err.message, batch);
          return;
        }
        // Distinguish explicit SERVER_DRAINING rejection (outcomeUnknown=false) from ACK_TIMEOUT (true).
        isServerDraining = err.code === 'SERVER_DRAINING';
        this.outcomeUnknown = err.outcomeUnknown;
        this.outcomeUnknownSince = err.outcomeUnknown
          ? (this.outcomeUnknownSince ?? Date.now())
          : null;
      } else if (err instanceof ApiClientError) {
        this.outcomeUnknown = false;
        this.outcomeUnknownSince = null;
        if (err.code === 'SERVER_DRAINING' && err.status === 503) {
          isServerDraining = true;
        } else if (err.status === 401) {
          this.setStatus(
            'auth_error',
            'Session expired. Sign in again to save your edits.',
            err.code,
          );
          this.onFatalError?.('auth_error', err.message, batch);
          return;
        } else if (err.code === 'IDEMPOTENCY_KEY_REUSED') {
          const msg =
            'A pending batch conflicted with a reused batch ID. Sync the latest board or download a local backup.';
          this.setStatus('error', msg, err.code);
          this.onFatalError?.('error', msg, batch);
          return;
        } else if (err.status === 403 || err.status === 409) {
          this.setStatus(
            'read_only_error',
            err.code === 'WORKSPACE_ARCHIVED'
              ? 'Workspace was archived. Local edits are preserved on screen only.'
              : 'Editing permission changed. Local edits cannot be saved.',
            err.code,
          );
          this.onFatalError?.('read_only_error', err.message, batch);
          return;
        } else if (err.status === 400) {
          this.setStatus(
            'error',
            err.message || 'Server rejected an invalid edit batch.',
            err.code,
          );
          this.onFatalError?.('error', err.message, batch);
          return;
        }
      } else {
        this.outcomeUnknown = false;
        this.outcomeUnknownSince = null;
      }

      // Transient network error, SERVER_DRAINING, ACK_TIMEOUT, 429, or 5xx:
      // keep SAME clientBatchId & payload with bounded jittered sequential backoff.
      const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
      const baseDelay = BACKOFF_MS[Math.min(this.retryAttempt, BACKOFF_MS.length - 1)]!;
      const delay = computeJitteredBackoffMs(
        baseDelay,
        SYNC_LIMITS.SYNC_RETRY_JITTER_FACTOR,
        this.jitterRng,
      );
      this.retryAttempt += 1;

      const errorCode = isServerDraining
        ? 'SERVER_DRAINING'
        : this.outcomeUnknown
          ? 'ACK_TIMEOUT'
          : isOffline
            ? 'OFFLINE'
            : 'RETRYING';
      const message = isServerDraining
        ? 'Server is restarting — edits kept locally and retrying shortly.'
        : this.outcomeUnknown
          ? 'Save confirmation delayed — retrying safely with the same batch ID.'
          : isOffline
            ? 'Offline — edits kept locally and will retry when reconnected.'
            : 'Save interrupted — retrying with the same batch ID.';
      this.setStatus(isOffline ? 'offline' : 'retrying', message, errorCode);

      this.clearRetryTimer();
      if (!isOffline) {
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null;
          void this.flushNow();
        }, delay);
      }
    }
  }

  private setStatus(
    status: SaveStatus,
    error: string | null,
    errorCode: string | null = null,
  ): void {
    this.status = status;
    this.lastError = error;
    this.lastErrorCode = errorCode;
    this.emitStatus();
  }

  private emitStatus(): void {
    this.onStatusChange?.(this.getSnapshot());
  }

  private clearFlushTimers(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.maxWaitTimer !== null) {
      clearTimeout(this.maxWaitTimer);
      this.maxWaitTimer = null;
    }
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }
}
