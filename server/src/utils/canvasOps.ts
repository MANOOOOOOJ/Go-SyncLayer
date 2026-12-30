import { createHash } from 'node:crypto';
import {
  canonicalizeBatchOpsPayload,
  type ApplyCanvasOpsResponseDTO,
  type CanvasDocumentDTO,
  type CanvasObjectDTO,
  type CanvasObjectProps,
  type CanvasObjectType,
  type CanvasOp,
  type CanvasViewport,
} from '@synclayer/shared';

export interface CanvasDocumentRow {
  id: string;
  workspaceId: string;
  title: string;
  gridEnabled: boolean;
  viewportJson: unknown;
  revision: number;
  updatedAt: Date;
}

export interface CanvasObjectRow {
  id: string;
  documentId: string;
  type: CanvasObjectType;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  zIndex: number;
  propsJson: unknown;
  version: number;
  revision: number;
  createdById: string | null;
  updatedById: string | null;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

function parseViewport(value: unknown): CanvasViewport | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (
    typeof v.x === 'number' &&
    Number.isFinite(v.x) &&
    typeof v.y === 'number' &&
    Number.isFinite(v.y) &&
    typeof v.scale === 'number' &&
    Number.isFinite(v.scale)
  ) {
    return { x: v.x, y: v.y, scale: v.scale };
  }
  return null;
}

export function toCanvasDocumentDTO(row: CanvasDocumentRow): CanvasDocumentDTO {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    title: row.title,
    gridEnabled: row.gridEnabled,
    viewport: parseViewport(row.viewportJson),
    revision: row.revision,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toCanvasObjectDTO(row: CanvasObjectRow): CanvasObjectDTO {
  return {
    id: row.id,
    documentId: row.documentId,
    type: row.type,
    x: row.x,
    y: row.y,
    width: row.width,
    height: row.height,
    rotation: row.rotation,
    zIndex: row.zIndex,
    props: row.propsJson as CanvasObjectProps,
    version: row.version,
    revision: row.revision,
    createdById: row.createdById,
    updatedById: row.updatedById,
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface BatchMutationCounts {
  created: number;
  updated: number;
  deleted: number;
  restored: number;
}

export function buildBatchActivityMeta(
  counts: BatchMutationCounts,
  boardTitle: string,
): { action: 'OBJECT_ADDED' | 'OBJECT_UPDATED' | 'OBJECT_DELETED'; summary: string } {
  const parts: string[] = [];
  if (counts.created > 0) parts.push(`added ${counts.created}`);
  if (counts.updated > 0) parts.push(`updated ${counts.updated}`);
  if (counts.restored > 0) parts.push(`restored ${counts.restored}`);
  if (counts.deleted > 0) parts.push(`deleted ${counts.deleted}`);

  const total = counts.created + counts.updated + counts.restored + counts.deleted;
  const action =
    counts.created > 0 && counts.deleted === 0 && counts.updated === 0
      ? 'OBJECT_ADDED'
      : counts.deleted > 0 && counts.created === 0 && counts.updated === 0
        ? 'OBJECT_DELETED'
        : 'OBJECT_UPDATED';

  const summary = `Canvas edit on "${boardTitle}": ${parts.join(', ')} object${total === 1 ? '' : 's'}`.slice(
    0,
    280,
  );
  return { action, summary };
}

/**
 * Deterministic SHA-256 hex digest of `canonicalJSON({ ops })`.
 * Excludes `baseRevision` (advisory telemetry metadata); per-op `baseVersion` values remain hashed.
 */
export function sha256CanonicalBatchOps(ops: readonly CanvasOp[]): string {
  return createHash('sha256').update(canonicalizeBatchOpsPayload(ops), 'utf8').digest('hex');
}

interface CacheEntry {
  expiresAt: number;
  response: ApplyCanvasOpsResponseDTO;
}

/**
 * Bounded in-memory LRU cache for retry-safe `clientBatchId` replays on a single server process.
 * Note: stable client-generated UUIDs also keep `CREATE` idempotent across restarts; Phase 7+
 * multi-instance deployments should swap this for a DB table or Redis store.
 */
export class BatchIdempotencyCache {
  private readonly entries = new Map<string, CacheEntry>();

  constructor(
    private readonly maxEntries = 500,
    private readonly ttlMs = 10 * 60 * 1000,
  ) {}

  get(key: string, now = Date.now()): ApplyCanvasOpsResponseDTO | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= now) {
      this.entries.delete(key);
      return null;
    }
    // Promote to most-recently-used position.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.response;
  }

  set(key: string, response: ApplyCanvasOpsResponseDTO, now = Date.now()): void {
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }
    this.entries.set(key, {
      expiresAt: now + this.ttlMs,
      response,
    });
  }

  get size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
  }
}
