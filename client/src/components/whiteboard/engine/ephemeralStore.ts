import {
  SYNC_LIMITS,
  type CursorRemovePayload,
  type CursorUpdatePayload,
  type PreviewClearPayload,
  type StrokePreviewBroadcastPayload,
  type TransformPreviewBroadcastPayload,
  type TransformPreviewItem,
} from '@synclayer/shared';

export interface RemoteCursorEntry extends CursorUpdatePayload {
  updatedAt: number;
}

export interface RemoteStrokeEntry extends StrokePreviewBroadcastPayload {
  updatedAt: number;
}

export interface RemoteTransformItemEntry {
  objectId: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  rotation?: number;
  scaleX?: number;
  scaleY?: number;
  userId: string;
  socketId: string;
  name: string;
  color: string;
  seq: number;
  updatedAt: number;
}

export interface EphemeralSnapshot {
  cursors: RemoteCursorEntry[];
  strokes: RemoteStrokeEntry[];
  transformItems: RemoteTransformItemEntry[];
}

interface RemoteTransformSession {
  userId: string;
  socketId: string;
  name: string;
  color: string;
  documentId: string;
  seq: number;
  updatedAt: number;
  items: Map<string, TransformPreviewItem>;
}

/**
 * High-frequency imperative store for ephemeral live cursors, stroke previews,
 * and object drag/transform previews.
 *
 * Kept strictly outside persistent `documentReducer` state so remote pointer/stroke
 * updates never mutate `docState`, increment revision, pollute undo/redo, or trigger
 * re-renders of persisted canvas objects. Notifications coalesce via `requestAnimationFrame`.
 */
export class EphemeralStore {
  private readonly cursors = new Map<string, RemoteCursorEntry>(); // keyed by socketId
  private readonly strokes = new Map<string, RemoteStrokeEntry>(); // keyed by `${socketId}:${strokeId}`
  private readonly strokeSeqs = new Map<string, number>();
  private readonly transforms = new Map<string, RemoteTransformSession>(); // keyed by socketId
  private readonly listeners = new Set<() => void>();
  private readonly rafListeners = new Set<() => void>();
  private version = 0;
  private rafId: number | null = null;
  private cachedSnapshot: EphemeralSnapshot = {
    cursors: [],
    strokes: [],
    transformItems: [],
  };

  private markDirty(): void {
    this.version += 1;
    // Rebuild immutable snapshot lazily only when notified frame fires.
    if (this.listeners.size > 0) {
      if (this.rafId === null) {
        if (typeof requestAnimationFrame === 'function') {
          this.rafId = requestAnimationFrame(() => {
            this.rafId = null;
            this.rebuildAndNotify();
          });
        } else {
          this.rebuildAndNotify();
        }
      }
    } else {
      this.rebuildSnapshot();
    }
    for (const fn of this.rafListeners) {
      fn();
    }
  }

  private rebuildSnapshot(): void {
    const transformItems: RemoteTransformItemEntry[] = [];
    // Resolve concurrent same-object previews by latest arrival timestamp (last-write-wins visually only).
    const byObject = new Map<string, RemoteTransformItemEntry>();
    for (const session of this.transforms.values()) {
      for (const item of session.items.values()) {
        const prev = byObject.get(item.objectId);
        if (!prev || session.updatedAt >= prev.updatedAt) {
          byObject.set(item.objectId, {
            ...item,
            userId: session.userId,
            socketId: session.socketId,
            name: session.name,
            color: session.color,
            seq: session.seq,
            updatedAt: session.updatedAt,
          });
        }
      }
    }
    for (const entry of byObject.values()) {
      transformItems.push(entry);
    }

    this.cachedSnapshot = {
      cursors: Array.from(this.cursors.values()),
      strokes: Array.from(this.strokes.values()),
      transformItems,
    };
  }

  private rebuildAndNotify(): void {
    this.rebuildSnapshot();
    for (const listener of this.listeners) {
      listener();
    }
  }

  getSnapshot(): EphemeralSnapshot {
    return this.cachedSnapshot;
  }

  getVersion(): number {
    return this.version;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0 && this.rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    };
  }

  applyCursorUpdate(payload: CursorUpdatePayload, now = Date.now()): void {
    this.cursors.set(payload.socketId, { ...payload, updatedAt: now });
    if (this.cursors.size > SYNC_LIMITS.MAX_ACTIVE_REMOTE_PREVIEWS) {
      let oldestKey: string | null = null;
      let oldestTs = Infinity;
      for (const [k, v] of this.cursors.entries()) {
        if (v.updatedAt < oldestTs) {
          oldestTs = v.updatedAt;
          oldestKey = k;
        }
      }
      if (oldestKey) this.cursors.delete(oldestKey);
    }
    this.markDirty();
  }

  applyCursorRemove(payload: CursorRemovePayload): void {
    const existing = this.cursors.get(payload.socketId);
    if (!existing || existing.documentId !== payload.documentId) return;
    this.cursors.delete(payload.socketId);
    this.markDirty();
  }

  applyStrokePreview(payload: StrokePreviewBroadcastPayload, now = Date.now()): void {
    const key = `${payload.socketId}:${payload.strokeId}`;
    const lastSeq = this.strokeSeqs.get(key);
    if (lastSeq !== undefined && payload.seq < lastSeq) {
      return; // Drop stale / out-of-order frame.
    }

    if (payload.phase === 'end' || payload.phase === 'cancel') {
      const existed = this.strokes.delete(key);
      this.strokeSeqs.delete(key);
      if (existed) this.markDirty();
      return;
    }

    // Cap stored active strokes to prevent unbounded accumulation.
    if (!this.strokes.has(key) && this.strokes.size >= SYNC_LIMITS.MAX_ACTIVE_REMOTE_PREVIEWS) {
      let oldestKey: string | null = null;
      let oldestTs = Infinity;
      for (const [k, v] of this.strokes.entries()) {
        if (v.updatedAt < oldestTs) {
          oldestTs = v.updatedAt;
          oldestKey = k;
        }
      }
      if (oldestKey) {
        this.strokes.delete(oldestKey);
        this.strokeSeqs.delete(oldestKey);
      }
    }

    this.strokeSeqs.set(key, payload.seq);
    this.strokes.set(key, { ...payload, updatedAt: now });
    this.markDirty();
  }

  applyTransformPreview(payload: TransformPreviewBroadcastPayload, now = Date.now()): void {
    const existing = this.transforms.get(payload.socketId);
    if (existing && existing.documentId === payload.documentId && payload.seq < existing.seq) {
      return; // Drop stale / out-of-order frame.
    }

    if (payload.phase === 'end' || payload.phase === 'cancel') {
      if (existing && existing.documentId === payload.documentId) {
        this.transforms.delete(payload.socketId);
        this.markDirty();
      }
      return;
    }

    if (
      !existing &&
      this.transforms.size >= SYNC_LIMITS.MAX_ACTIVE_REMOTE_PREVIEWS
    ) {
      let oldestKey: string | null = null;
      let oldestTs = Infinity;
      for (const [k, v] of this.transforms.entries()) {
        if (v.updatedAt < oldestTs) {
          oldestTs = v.updatedAt;
          oldestKey = k;
        }
      }
      if (oldestKey) this.transforms.delete(oldestKey);
    }

    const items = new Map<string, TransformPreviewItem>();
    for (const item of payload.items) {
      items.set(item.objectId, item);
    }
    this.transforms.set(payload.socketId, {
      userId: payload.userId,
      socketId: payload.socketId,
      name: payload.name,
      color: payload.color,
      documentId: payload.documentId,
      seq: payload.seq,
      updatedAt: now,
      items,
    });
    this.markDirty();
  }

  applyPreviewClear(payload: PreviewClearPayload): void {
    let changed = false;
    const prefix = `${payload.socketId}:`;
    for (const [key, entry] of Array.from(this.strokes.entries())) {
      if (key.startsWith(prefix) && entry.documentId === payload.documentId) {
        this.strokes.delete(key);
        this.strokeSeqs.delete(key);
        changed = true;
      }
    }
    const tr = this.transforms.get(payload.socketId);
    if (tr && tr.documentId === payload.documentId) {
      this.transforms.delete(payload.socketId);
      changed = true;
    }
    if (changed) this.markDirty();
  }

  /**
   * Reconciles remote transform ghost previews when authoritative REST object versions update,
   * dropping any preview covering objects that just received a canonical update.
   */
  reconcileObjects(updatedObjectIds: Iterable<string>): void {
    const idSet = new Set(updatedObjectIds);
    if (idSet.size === 0 || this.transforms.size === 0) return;
    let changed = false;
    for (const [socketId, session] of Array.from(this.transforms.entries())) {
      for (const oid of idSet) {
        if (session.items.delete(oid)) {
          changed = true;
        }
      }
      if (session.items.size === 0) {
        this.transforms.delete(socketId);
      }
    }
    if (changed) this.markDirty();
  }

  pruneStale(now = Date.now()): boolean {
    let changed = false;
    for (const [socketId, cursor] of Array.from(this.cursors.entries())) {
      if (now - cursor.updatedAt > SYNC_LIMITS.CURSOR_STALE_MS) {
        this.cursors.delete(socketId);
        changed = true;
      }
    }
    for (const [key, stroke] of Array.from(this.strokes.entries())) {
      if (now - stroke.updatedAt > SYNC_LIMITS.PREVIEW_STALE_MS) {
        this.strokes.delete(key);
        this.strokeSeqs.delete(key);
        changed = true;
      }
    }
    for (const [socketId, session] of Array.from(this.transforms.entries())) {
      if (now - session.updatedAt > SYNC_LIMITS.PREVIEW_STALE_MS) {
        this.transforms.delete(socketId);
        changed = true;
      }
    }
    if (changed) this.markDirty();
    return changed;
  }

  hasEntries(): boolean {
    return this.cursors.size > 0 || this.strokes.size > 0 || this.transforms.size > 0;
  }

  clearAll(): void {
    if (!this.hasEntries() && this.strokeSeqs.size === 0) return;
    this.cursors.clear();
    this.strokes.clear();
    this.strokeSeqs.clear();
    this.transforms.clear();
    this.markDirty();
  }

  dispose(): void {
    if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.listeners.clear();
    this.rafListeners.clear();
    this.cursors.clear();
    this.strokes.clear();
    this.strokeSeqs.clear();
    this.transforms.clear();
    this.rebuildSnapshot();
  }
}
