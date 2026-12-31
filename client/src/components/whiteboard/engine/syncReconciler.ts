import {
  SYNC_LIMITS,
  getUtf8ByteLength,
  type ApplyCanvasOpsResponseDTO,
  type CanvasDocumentDTO,
  type CanvasObjectDTO,
  type CanvasOp,
  type CanvasOpsAppliedPayload,
  type CanvasSyncRequiredPayload,
  type DocumentSnapshotDTO,
} from '@synclayer/shared';
import { computeJitteredBackoffMs } from './autosaveQueue';
import { reconcileBatchAck, type AckReconciliationResult } from './conflictReconcile';

export type SyncReason =
  | 'VERSION_RESTORED'
  | 'FULL_SNAPSHOT'
  | 'GAP'
  | 'RECONNECT'
  | 'FOREGROUND_CHECK'
  | 'DOCUMENT_UPDATED';

const SYNC_REASON_PRIORITY: Record<SyncReason, number> = {
  VERSION_RESTORED: 6,
  FULL_SNAPSHOT: 5,
  GAP: 4,
  RECONNECT: 3,
  FOREGROUND_CHECK: 2,
  DOCUMENT_UPDATED: 1,
};

const SEEN_BATCH_MAX_ENTRIES = 200;
const SEEN_BATCH_TTL_MS = 5 * 60 * 1000;
const MAX_FOLLOW_UPS = 3;

interface BufferedRevisionEntry {
  event: CanvasOpsAppliedPayload;
  bytes: number;
  receivedAt: number;
}

export interface FullSnapshotMergeInput {
  localObjects: Record<string, CanvasObjectDTO>;
  snapshot: DocumentSnapshotDTO;
  protectedIds: ReadonlySet<string>;
  serverKnownIds: ReadonlySet<string>;
  historyObjectIds: ReadonlySet<string>;
  supersededObjectIds: ReadonlySet<string>;
  reason: SyncReason;
}

export interface FullSnapshotMergeResult {
  objectsById: Record<string, CanvasObjectDTO>;
  addedServerKnownIds: string[];
  supersededToAdd: string[];
  stalePendingIds: string[];
  deletedSelectedIds: string[];
  reconciledIds: string[];
  resetHistory: boolean;
}

/**
 * Deterministic two-pass full-snapshot reconciliation (Revision 4.1 Section 4.4):
 * - Pass 1 preserves protected local edits without rebasing `baseVersion`, and guards
 *   against stale snapshot versions (`srvObj.version < localObj.version`).
 * - Pass 2 preserves unsaved local CREATEs, pending/in-flight edits on remotely deleted
 *   objects, broadcasts newer than this snapshot (`localObj.revision > snapshot.revision`),
 *   and own committed soft-delete tombstones still referenced by local undo/redo (except on
 *   `VERSION_RESTORED`). Absent unprotected objects are omitted cleanly without fake versions.
 */
export function mergeFullSnapshot(input: FullSnapshotMergeInput): FullSnapshotMergeResult {
  const {
    localObjects,
    snapshot,
    protectedIds,
    serverKnownIds,
    historyObjectIds,
    supersededObjectIds,
    reason,
  } = input;

  const snapshotMap = new Map<string, CanvasObjectDTO>();
  for (const obj of snapshot.objects) {
    snapshotMap.set(obj.id, obj);
  }

  const nextMap: Record<string, CanvasObjectDTO> = {};
  const addedServerKnownIds: string[] = [];
  const supersededToAdd: string[] = [];
  const stalePendingIds: string[] = [];
  const deletedSelectedIds: string[] = [];
  const reconciledIds: string[] = [];

  // Pass 1: Every canonical active object in snapshot.
  for (const srvObj of snapshotMap.values()) {
    addedServerKnownIds.push(srvObj.id);
    if (protectedIds.has(srvObj.id)) {
      const localObj = localObjects[srvObj.id];
      if (localObj) {
        nextMap[srvObj.id] = localObj;
        if (srvObj.version > localObj.version) {
          stalePendingIds.push(srvObj.id);
        }
      }
      continue;
    }

    const localObj = localObjects[srvObj.id];
    if (!localObj || srvObj.version >= localObj.version) {
      nextMap[srvObj.id] = srvObj;
      reconciledIds.push(srvObj.id);
    } else {
      // Guard against stale snapshot rolling back a newer live broadcast.
      nextMap[srvObj.id] = localObj;
    }
  }

  // Pass 2: Local objects absent from canonical active snapshot.
  for (const localObj of Object.values(localObjects)) {
    if (snapshotMap.has(localObj.id)) continue;

    const isProtected = protectedIds.has(localObj.id);
    const isServerKnown = serverKnownIds.has(localObj.id);

    // 1. Unsaved local CREATE -> keep untouched.
    if (!isServerKnown && isProtected) {
      nextMap[localObj.id] = localObj;
      continue;
    }

    // 2. Pending / in-flight edit on remotely deleted object -> preserve until ack resolves.
    if (isServerKnown && isProtected) {
      nextMap[localObj.id] = localObj;
      stalePendingIds.push(localObj.id);
      continue;
    }

    // 3. Created by newer broadcast than this snapshot -> keep.
    if (localObj.revision > snapshot.document.revision) {
      nextMap[localObj.id] = localObj;
      continue;
    }

    // 4. Own committed soft-delete tombstone still needed for Ctrl+Z (not on VERSION_RESTORED).
    if (
      localObj.deletedAt !== null &&
      reason !== 'VERSION_RESTORED' &&
      historyObjectIds.has(localObj.id) &&
      !supersededObjectIds.has(localObj.id)
    ) {
      nextMap[localObj.id] = localObj;
      continue;
    }

    // 5. Remotely deleted or removed by restore -> omit cleanly (zero fake version).
    if (localObj.deletedAt === null) {
      deletedSelectedIds.push(localObj.id);
      reconciledIds.push(localObj.id);
    }
    if (historyObjectIds.has(localObj.id)) {
      supersededToAdd.push(localObj.id);
    }
  }

  return {
    objectsById: nextMap,
    addedServerKnownIds,
    supersededToAdd,
    stalePendingIds,
    deletedSelectedIds,
    reconciledIds,
    resetHistory: reason === 'VERSION_RESTORED',
  };
}

export interface SyncReconcilerCallbacks {
  documentId: string;
  loadSnapshot: (sinceRevision?: number, signal?: AbortSignal) => Promise<DocumentSnapshotDTO>;
  getLocalObjects: () => Record<string, CanvasObjectDTO>;
  getLocalGridEnabled: () => boolean;
  getPendingObjectIds: () => ReadonlySet<string>;
  getServerKnownIds: () => ReadonlySet<string>;
  getHistoryObjectIds: () => ReadonlySet<string>;
  getSupersededObjectIds: () => ReadonlySet<string>;
  addServerKnownIds: (ids: readonly string[]) => void;
  canRunSync: () => boolean;
  isForegroundEligible: () => boolean;
  applyMetadataPreserveViewport: (
    doc: CanvasDocumentDTO,
    workspace: DocumentSnapshotDTO['workspace'],
  ) => void;
  applyServerObjects: (args: {
    objects: readonly CanvasObjectDTO[];
    revision: number;
    protectedIds?: ReadonlySet<string>;
    versionUpdates?: Record<string, number>;
    onlyIfNewerVersion?: boolean;
    advanceRevision?: boolean;
  }) => void;
  replaceMergedSnapshot: (objectsById: Record<string, CanvasObjectDTO>, revision: number) => void;
  markHistorySuperseded: (objectIds: readonly string[]) => void;
  resetHistory: () => void;
  pruneSelectedIds: (deletedIds: readonly string[]) => void;
  reconcileEphemerals: (objectIds: readonly string[]) => void;
  onAckProcessed?: (result: AckReconciliationResult, response: ApplyCanvasOpsResponseDTO) => void;
  onNotice?: (message: string) => void;
  onSyncError?: (error: unknown) => void;
}

/**
 * Pure, framework-agnostic client synchronization engine (Phase 7C Revision 4.1):
 * - Separates contiguous `lastSyncedRevision` from observed `highestObservedRevision`
 * - Bounded out-of-order buffer (32 revs / 2 MB UTF-8 / gap 32 / 3s staleness)
 * - Selective pruning (`<= lastSyncedRevision`) + immediate contiguous drain
 * - Single-flight reconciliation with `pendingReason` priority escalation (preserves VERSION_RESTORED)
 * - `[1s, 2s, 4s, 8s, 30s]` error backoff with one-shot `manual: true` bypass
 * - Mandatory 30s foreground safety check (chained setTimeout) gated on hydration/auth/visibility/connection
 * - `syncGeneration` + `AbortController` invalidation on hide/disconnect/sign-out/document switch
 */
export class SyncReconciler {
  private readonly cb: SyncReconcilerCallbacks;
  private lastSyncedRevision = 0;
  private highestObservedRevision = 0;
  private seenBatchIds = new Map<string, number>();
  private buffer = new Map<number, BufferedRevisionEntry>();
  private bufferedBytes = 0;
  private oldestBufferedAt: number | null = null;
  private syncGeneration = 0;
  private syncInFlight: Promise<void> | null = null;
  private activeAbort: AbortController | null = null;
  private pendingReason: SyncReason | null = null;
  private lastSyncCompletedAt = 0;
  private hydrated = false;
  private disposed = false;
  private errorAttempt = 0;
  private nextAllowedSyncAt = 0;
  private followUpCount = 0;
  private foregroundTimer: ReturnType<typeof setTimeout> | null = null;
  private retryBackoffTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(callbacks: SyncReconcilerCallbacks) {
    this.cb = callbacks;
  }

  getLastSyncedRevision(): number {
    return this.lastSyncedRevision;
  }

  getHighestObservedRevision(): number {
    return this.highestObservedRevision;
  }

  getBufferedCount(): number {
    return this.buffer.size;
  }

  getBufferedBytes(): number {
    return this.bufferedBytes;
  }

  isHydrated(): boolean {
    return this.hydrated;
  }

  isSyncInFlight(): boolean {
    return this.syncInFlight !== null;
  }

  markHydrated(initialRevision: number): void {
    if (this.disposed) return;
    this.lastSyncedRevision = initialRevision;
    this.highestObservedRevision = initialRevision;
    this.clearRevisionBuffer();
    this.pendingReason = null;
    this.errorAttempt = 0;
    this.nextAllowedSyncAt = 0;
    this.followUpCount = 0;
    this.lastSyncCompletedAt = Date.now();
    this.hydrated = true;
    this.scheduleForegroundCheck();
  }

  markBatchSeen(clientBatchId: string, now = Date.now()): void {
    this.rememberBatch(clientBatchId, now);
  }

  handleRemoteOpsApplied(event: CanvasOpsAppliedPayload): void {
    if (this.disposed || event.documentId !== this.cb.documentId) return;
    if (this.hasSeenBatch(event.clientBatchId)) return;

    this.highestObservedRevision = Math.max(this.highestObservedRevision, event.revision);

    if (event.revision <= this.lastSyncedRevision) {
      this.cb.applyServerObjects({
        objects: event.appliedObjects,
        revision: event.revision,
        protectedIds: this.cb.getPendingObjectIds(),
        onlyIfNewerVersion: true,
        advanceRevision: false,
      });
      this.rememberBatch(event.clientBatchId);
      return;
    }

    if (event.revision === this.lastSyncedRevision + 1) {
      this.applyContiguousEvent(event);
      this.drainContiguousBuffer();
      if (this.highestObservedRevision > this.lastSyncedRevision && this.buffer.size === 0) {
        this.requestSync('GAP');
      } else {
        this.scheduleForegroundCheck();
      }
      return;
    }

    // Out-of-order: enforce count (32), UTF-8 byte (2 MB), gap (32), and staleness (3s) bounds.
    const bytes = getUtf8ByteLength(JSON.stringify(event));
    const gap = event.revision - this.lastSyncedRevision;
    const now = Date.now();
    const isStale =
      this.oldestBufferedAt !== null &&
      now - this.oldestBufferedAt > SYNC_LIMITS.BUFFER_STALE_MS;

    if (
      gap > SYNC_LIMITS.MAX_BUFFERED_REVISIONS ||
      isStale ||
      this.buffer.size >= SYNC_LIMITS.MAX_BUFFERED_REVISIONS ||
      this.bufferedBytes + bytes > SYNC_LIMITS.MAX_BUFFERED_REVISION_BYTES
    ) {
      this.clearRevisionBuffer(); // NEVER touches protectedIds or AutosaveQueue.
      const totalGap = this.highestObservedRevision - this.lastSyncedRevision;
      this.requestSync(totalGap > SYNC_LIMITS.RECONNECT_FULL_SYNC_GAP ? 'FULL_SNAPSHOT' : 'GAP');
      return;
    }

    if (!this.buffer.has(event.revision)) {
      this.buffer.set(event.revision, { event, bytes, receivedAt: now });
      this.bufferedBytes += bytes;
      if (this.oldestBufferedAt === null) {
        this.oldestBufferedAt = now;
      }
    }
    this.requestSync('GAP');
  }

  handleSyncRequired(payload: CanvasSyncRequiredPayload): void {
    if (this.disposed || payload.documentId !== this.cb.documentId) return;
    this.highestObservedRevision = Math.max(this.highestObservedRevision, payload.serverRevision);

    if (payload.reason === 'VERSION_RESTORED') {
      this.requestSync('VERSION_RESTORED');
      return;
    }
    if (payload.reason === 'DOCUMENT_UPDATED') {
      this.requestSync('DOCUMENT_UPDATED');
      return;
    }
    // BATCH_TOO_LARGE
    const gap = this.highestObservedRevision - this.lastSyncedRevision;
    this.requestSync(gap > SYNC_LIMITS.RECONNECT_FULL_SYNC_GAP ? 'FULL_SNAPSHOT' : 'GAP');
  }

  handleReconnectAck(serverRevision: number | undefined): void {
    if (this.disposed) return;
    this.errorAttempt = 0;
    this.nextAllowedSyncAt = 0;
    this.clearRetryBackoffTimer();

    if (serverRevision !== undefined) {
      this.highestObservedRevision = Math.max(this.highestObservedRevision, serverRevision);
      if (serverRevision > this.lastSyncedRevision) {
        this.requestSync('RECONNECT');
        return;
      }
    }
    this.lastSyncCompletedAt = Date.now();
    this.scheduleForegroundCheck();
  }

  handleBatchAck(
    sentOps: readonly CanvasOp[],
    response: ApplyCanvasOpsResponseDTO,
    remainingPendingIds: ReadonlySet<string>,
  ): AckReconciliationResult {
    this.rememberBatch(response.clientBatchId);
    const result = reconcileBatchAck(sentOps, response, remainingPendingIds);

    const knownIds = new Set<string>();
    for (const obj of response.appliedObjects) knownIds.add(obj.id);
    for (const rej of response.rejected) {
      if (rej.serverObject) knownIds.add(rej.serverObject.id);
    }
    if (knownIds.size > 0) {
      this.cb.addServerKnownIds(Array.from(knownIds));
    }

    this.highestObservedRevision = Math.max(
      this.highestObservedRevision,
      response.documentRevision,
    );

    const isContiguous = response.documentRevision <= this.lastSyncedRevision + 1;
    this.cb.applyServerObjects({
      objects: result.objectsToApply,
      revision: response.documentRevision,
      versionUpdates: result.rebaseVersions,
      onlyIfNewerVersion: true,
      advanceRevision: isContiguous,
    });
    this.cb.reconcileEphemerals(result.objectsToApply.map((o) => o.id));
    if (result.supersededObjectIds.length > 0) {
      this.cb.markHistorySuperseded(result.supersededObjectIds);
    }

    const deletedIds = result.objectsToApply
      .filter((o) => o.deletedAt !== null)
      .map((o) => o.id);
    if (deletedIds.length > 0) {
      this.cb.pruneSelectedIds(deletedIds);
    }

    if (isContiguous) {
      this.lastSyncedRevision = Math.max(this.lastSyncedRevision, response.documentRevision);
      this.lastSyncCompletedAt = Date.now();
      this.drainContiguousBuffer();
      if (this.highestObservedRevision > this.lastSyncedRevision && this.buffer.size === 0) {
        this.requestSync('GAP');
      } else {
        this.scheduleForegroundCheck();
      }
    } else {
      // Hold lastSyncedRevision so missed intermediate revision(s) are recovered contiguously.
      this.requestSync('GAP');
    }

    this.cb.onAckProcessed?.(result, response);
    return result;
  }

  requestSync(reason: SyncReason, options?: { manual?: boolean }): void {
    if (this.disposed || !this.cb.canRunSync()) return;

    if (this.syncInFlight) {
      this.pendingReason = this.escalateReason(this.pendingReason, reason);
      return;
    }

    const now = Date.now();
    // D4.1: Manual Sync bypasses nextAllowedSyncAt ONCE without disabling automatic backoff on failure.
    const bypassBackoff = reason === 'VERSION_RESTORED' || options?.manual === true;
    if (now < this.nextAllowedSyncAt && !bypassBackoff) {
      this.scheduleRetryBackoff();
      return;
    }

    void this.executeReconciliation(reason);
  }

  handleVisibilityChange(visibilityState: DocumentVisibilityState): void {
    if (this.disposed) return;
    if (visibilityState !== 'visible') {
      // Cancel BOTH foreground and retry backoff timers while hidden (zero background polling).
      this.clearForegroundTimer();
      this.clearRetryBackoffTimer();
      return;
    }
    if (!this.cb.isForegroundEligible()) return;
    const idleMs = Date.now() - this.lastSyncCompletedAt;
    if (idleMs >= SYNC_LIMITS.REFOCUS_SYNC_MIN_IDLE_MS) {
      this.requestSync('FOREGROUND_CHECK');
    }
    this.scheduleForegroundCheck();
  }

  syncEligibilityUpdated(): void {
    if (this.disposed) return;
    if (this.cb.isForegroundEligible()) {
      this.scheduleForegroundCheck();
    } else {
      this.clearForegroundTimer();
      this.clearRetryBackoffTimer();
    }
  }

  /**
   * Cancels all pending sync timers, aborts in-flight HTTP work, invalidates stale async
   * responses via `syncGeneration`, and clears out-of-order buffers (never touches local ops).
   */
  cancelAllSyncWork(): void {
    this.syncGeneration += 1;
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }
    this.syncInFlight = null;
    this.pendingReason = null;
    this.clearRevisionBuffer();
    this.clearForegroundTimer();
    this.clearRetryBackoffTimer();
    this.errorAttempt = 0;
    this.nextAllowedSyncAt = 0;
    this.followUpCount = 0;
  }

  dispose(): void {
    this.disposed = true;
    this.hydrated = false;
    this.cancelAllSyncWork();
    this.seenBatchIds.clear();
  }

  private escalateReason(current: SyncReason | null, next: SyncReason): SyncReason {
    if (!current) return next;
    return SYNC_REASON_PRIORITY[next] > SYNC_REASON_PRIORITY[current] ? next : current;
  }

  private async executeReconciliation(reason: SyncReason): Promise<void> {
    const myGen = this.syncGeneration;
    const controller = new AbortController();
    this.activeAbort = controller;

    this.syncInFlight = (async () => {
      let succeeded = false;
      try {
        const fromRev = this.lastSyncedRevision;
        const gap = this.highestObservedRevision - fromRev;
        const useFull =
          reason === 'VERSION_RESTORED' ||
          reason === 'FULL_SNAPSHOT' ||
          gap > SYNC_LIMITS.RECONNECT_FULL_SYNC_GAP;

        const payload = await this.cb.loadSnapshot(useFull ? undefined : fromRev, controller.signal);
        if (this.disposed || controller.signal.aborted || myGen !== this.syncGeneration) return;

        // Strictly reject stale responses (never regress lastSyncedRevision).
        if (payload.document.revision < this.lastSyncedRevision) return;

        // Capture prevGridEnabled BEFORE applying metadata so gridEnabled-only restores are detected.
        const prevGridEnabled = this.cb.getLocalGridEnabled();
        // Always update title/gridEnabled/workspace metadata (even on unchanged-rev DOCUMENT_UPDATED),
        // without overwriting the peer's localStorage viewport.
        this.cb.applyMetadataPreserveViewport(payload.document, payload.workspace);

        if (payload.isDelta) {
          const gridChanged = payload.document.gridEnabled !== prevGridEnabled;
          if (payload.objects.length === 0 && payload.document.revision > fromRev && !gridChanged) {
            const full = await this.cb.loadSnapshot(undefined, controller.signal);
            if (this.disposed || controller.signal.aborted || myGen !== this.syncGeneration) return;
            if (full.document.revision < this.lastSyncedRevision) return;
            this.cb.applyMetadataPreserveViewport(full.document, full.workspace);
            this.applyFullSnapshotMerge(full, reason);
          } else {
            this.applyDeltaMerge(payload);
          }
        } else {
          this.applyFullSnapshotMerge(payload, reason);
        }

        // D4.2: Prune only revisions <= lastSyncedRevision; drain valid higher buffered revisions immediately.
        if (reason === 'VERSION_RESTORED') {
          this.clearRevisionBuffer();
        } else {
          this.pruneRevisionBufferUpTo(this.lastSyncedRevision);
          this.drainContiguousBuffer();
        }

        this.lastSyncCompletedAt = Date.now();
        this.errorAttempt = 0;
        this.nextAllowedSyncAt = 0;
        this.clearRetryBackoffTimer();
        succeeded = true;
      } catch (err) {
        if (this.disposed || controller.signal.aborted || myGen !== this.syncGeneration) return;
        const backoffTable = SYNC_LIMITS.SYNC_RETRY_BACKOFF_MS;
        const baseDelay = backoffTable[Math.min(this.errorAttempt, backoffTable.length - 1)]!;
        const delay = computeJitteredBackoffMs(baseDelay, SYNC_LIMITS.SYNC_RETRY_JITTER_FACTOR);
        this.errorAttempt += 1;
        this.nextAllowedSyncAt = Date.now() + delay;
        this.cb.onSyncError?.(err);
        this.scheduleRetryBackoff();
      } finally {
        if (this.activeAbort === controller) this.activeAbort = null;
        if (myGen === this.syncGeneration) this.syncInFlight = null;
      }

      if (!succeeded || this.disposed || myGen !== this.syncGeneration || !this.cb.canRunSync()) {
        return;
      }

      const nextReason =
        this.pendingReason ??
        (this.highestObservedRevision > this.lastSyncedRevision &&
        this.followUpCount < MAX_FOLLOW_UPS
          ? 'GAP'
          : null);
      this.pendingReason = null;

      if (nextReason) {
        if (nextReason === 'GAP') this.followUpCount += 1;
        else this.followUpCount = 0;
        this.requestSync(nextReason);
      } else {
        this.followUpCount = 0;
        this.scheduleForegroundCheck();
      }
    })();

    await this.syncInFlight;
  }

  private applyContiguousEvent(event: CanvasOpsAppliedPayload): void {
    const protectedIds = this.cb.getPendingObjectIds();
    this.cb.applyServerObjects({
      objects: event.appliedObjects,
      revision: event.revision,
      protectedIds,
      onlyIfNewerVersion: true,
      advanceRevision: true,
    });
    this.cb.addServerKnownIds(event.appliedObjects.map((o) => o.id));
    this.markOverlappingHistorySuperseded(event.appliedObjects.map((o) => o.id));
    const deletedIds = event.appliedObjects
      .filter((o) => o.deletedAt !== null && !protectedIds.has(o.id))
      .map((o) => o.id);
    if (deletedIds.length > 0) this.cb.pruneSelectedIds(deletedIds);
    this.cb.reconcileEphemerals(event.appliedObjects.map((o) => o.id));
    this.rememberBatch(event.clientBatchId);
    this.lastSyncedRevision = event.revision;
    this.lastSyncCompletedAt = Date.now();
    this.errorAttempt = 0;
    this.nextAllowedSyncAt = 0;
    this.followUpCount = 0;
  }

  private applyDeltaMerge(delta: DocumentSnapshotDTO): void {
    const protectedIds = this.cb.getPendingObjectIds();
    const ids = delta.objects.map((o) => o.id);
    if (ids.length > 0) {
      this.cb.addServerKnownIds(ids);
      this.cb.applyServerObjects({
        objects: delta.objects,
        revision: delta.document.revision,
        protectedIds,
        onlyIfNewerVersion: true,
        advanceRevision: true,
      });
      this.markOverlappingHistorySuperseded(ids);
      const deletedIds = delta.objects
        .filter((o) => o.deletedAt !== null && !protectedIds.has(o.id))
        .map((o) => o.id);
      if (deletedIds.length > 0) this.cb.pruneSelectedIds(deletedIds);
      this.cb.reconcileEphemerals(ids);
    }
    this.lastSyncedRevision = delta.document.revision;
    this.highestObservedRevision = Math.max(
      this.highestObservedRevision,
      delta.document.revision,
    );
  }

  private applyFullSnapshotMerge(snapshot: DocumentSnapshotDTO, reason: SyncReason): void {
    const merged = mergeFullSnapshot({
      localObjects: this.cb.getLocalObjects(),
      snapshot,
      protectedIds: this.cb.getPendingObjectIds(),
      serverKnownIds: this.cb.getServerKnownIds(),
      historyObjectIds: this.cb.getHistoryObjectIds(),
      supersededObjectIds: this.cb.getSupersededObjectIds(),
      reason,
    });

    if (merged.addedServerKnownIds.length > 0) {
      this.cb.addServerKnownIds(merged.addedServerKnownIds);
    }
    this.cb.replaceMergedSnapshot(merged.objectsById, snapshot.document.revision);
    if (merged.reconciledIds.length > 0) {
      this.cb.reconcileEphemerals(merged.reconciledIds);
    }
    if (merged.deletedSelectedIds.length > 0) {
      this.cb.pruneSelectedIds(merged.deletedSelectedIds);
    }
    if (merged.resetHistory) {
      this.cb.resetHistory();
      this.cb.onNotice?.(
        merged.stalePendingIds.length > 0
          ? 'Board was restored to another version. Undo history was reset; review any pending local edits.'
          : 'Board was restored to another version. Undo history was reset.',
      );
    } else if (merged.supersededToAdd.length > 0) {
      this.cb.markHistorySuperseded(merged.supersededToAdd);
    }

    this.lastSyncedRevision = snapshot.document.revision;
    this.highestObservedRevision = Math.max(
      this.highestObservedRevision,
      snapshot.document.revision,
    );
  }

  private drainContiguousBuffer(): void {
    while (true) {
      const nextRev = this.lastSyncedRevision + 1;
      const entry = this.buffer.get(nextRev);
      if (!entry) break;
      this.buffer.delete(nextRev);
      this.bufferedBytes = Math.max(0, this.bufferedBytes - entry.bytes);
      if (!this.hasSeenBatch(entry.event.clientBatchId)) {
        this.applyContiguousEvent(entry.event);
      }
    }
    this.recomputeOldestBufferedAt();
  }

  private pruneRevisionBufferUpTo(upToRevision: number): void {
    for (const [rev, entry] of Array.from(this.buffer.entries())) {
      if (rev <= upToRevision) {
        this.buffer.delete(rev);
        this.bufferedBytes = Math.max(0, this.bufferedBytes - entry.bytes);
      }
    }
    this.recomputeOldestBufferedAt();
  }

  private clearRevisionBuffer(): void {
    this.buffer.clear();
    this.bufferedBytes = 0;
    this.oldestBufferedAt = null;
  }

  private recomputeOldestBufferedAt(): void {
    if (this.buffer.size === 0) {
      this.oldestBufferedAt = null;
      return;
    }
    let oldest = Infinity;
    for (const entry of this.buffer.values()) {
      if (entry.receivedAt < oldest) oldest = entry.receivedAt;
    }
    this.oldestBufferedAt = Number.isFinite(oldest) ? oldest : null;
  }

  private markOverlappingHistorySuperseded(remoteObjectIds: readonly string[]): void {
    const historyIds = this.cb.getHistoryObjectIds();
    const overlap = remoteObjectIds.filter((id) => historyIds.has(id));
    if (overlap.length > 0) {
      this.cb.markHistorySuperseded(overlap);
    }
  }

  private hasSeenBatch(clientBatchId: string, now = Date.now()): boolean {
    const exp = this.seenBatchIds.get(clientBatchId);
    if (exp === undefined) return false;
    if (exp <= now) {
      this.seenBatchIds.delete(clientBatchId);
      return false;
    }
    return true;
  }

  private rememberBatch(clientBatchId: string, now = Date.now()): void {
    if (this.seenBatchIds.has(clientBatchId)) {
      this.seenBatchIds.delete(clientBatchId);
    } else if (this.seenBatchIds.size >= SEEN_BATCH_MAX_ENTRIES) {
      const oldestKey = this.seenBatchIds.keys().next().value;
      if (oldestKey !== undefined) this.seenBatchIds.delete(oldestKey);
    }
    this.seenBatchIds.set(clientBatchId, now + SEEN_BATCH_TTL_MS);
  }

  private scheduleForegroundCheck(): void {
    this.clearForegroundTimer();
    if (this.disposed || !this.cb.isForegroundEligible()) return;

    const elapsed = Date.now() - this.lastSyncCompletedAt;
    const delay = Math.max(
      1_000,
      SYNC_LIMITS.FOREGROUND_SYNC_INTERVAL_MS - Math.max(0, elapsed),
    );
    this.foregroundTimer = setTimeout(() => {
      this.foregroundTimer = null;
      if (this.disposed || !this.cb.isForegroundEligible()) return;
      if (Date.now() - this.lastSyncCompletedAt < SYNC_LIMITS.FOREGROUND_SYNC_INTERVAL_MS) {
        this.scheduleForegroundCheck();
        return;
      }
      this.requestSync('FOREGROUND_CHECK');
      this.scheduleForegroundCheck();
    }, delay);
  }

  private scheduleRetryBackoff(): void {
    if (
      this.retryBackoffTimer !== null ||
      this.disposed ||
      !this.cb.isForegroundEligible() ||
      (typeof navigator !== 'undefined' && navigator.onLine === false)
    ) {
      return;
    }
    const waitMs = Math.max(100, this.nextAllowedSyncAt - Date.now());
    this.retryBackoffTimer = setTimeout(() => {
      this.retryBackoffTimer = null;
      if (
        this.disposed ||
        !this.cb.canRunSync() ||
        (typeof navigator !== 'undefined' && navigator.onLine === false)
      ) {
        return;
      }
      this.requestSync('GAP');
    }, waitMs);
  }

  private clearForegroundTimer(): void {
    if (this.foregroundTimer !== null) {
      clearTimeout(this.foregroundTimer);
      this.foregroundTimer = null;
    }
  }

  private clearRetryBackoffTimer(): void {
    if (this.retryBackoffTimer !== null) {
      clearTimeout(this.retryBackoffTimer);
      this.retryBackoffTimer = null;
    }
  }
}
