import type {
  ApplyCanvasOpsResponseDTO,
  CanvasObjectDTO,
  CanvasOp,
  CanvasOpRejectionDTO,
} from '@synclayer/shared';

function valuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === 'number' && typeof b === 'number') {
    return Math.abs(a - b) < 0.001;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}

/**
 * Checks whether canonical server state already matches the intent of a retried op
 * after a process-local idempotency cache miss (eviction or server restart).
 * Prevents false conflict warnings while never claiming durable exactly-once replay.
 */
export function isIntentAlreadyApplied(op: CanvasOp, serverObj: CanvasObjectDTO): boolean {
  if (op.kind === 'CREATE') {
    return serverObj.id === op.object.id && serverObj.documentId === op.object.documentId;
  }
  if (op.kind === 'DELETE') {
    return serverObj.deletedAt !== null;
  }
  if (op.kind === 'RESTORE') {
    return serverObj.deletedAt === null;
  }
  // UPDATE: all patched keys must already match canonical server state.
  const p = op.patch;
  if (p.x !== undefined && !valuesEqual(p.x, serverObj.x)) return false;
  if (p.y !== undefined && !valuesEqual(p.y, serverObj.y)) return false;
  if (p.width !== undefined && !valuesEqual(p.width, serverObj.width)) return false;
  if (p.height !== undefined && !valuesEqual(p.height, serverObj.height)) return false;
  if (p.rotation !== undefined && !valuesEqual(p.rotation, serverObj.rotation)) return false;
  if (p.zIndex !== undefined && !valuesEqual(p.zIndex, serverObj.zIndex)) return false;
  if (p.props !== undefined && !valuesEqual(p.props, serverObj.props)) return false;
  return true;
}

export interface AckReconciliationResult {
  /** Canonical server objects safe to write into document state (excludes newer pending local edits). */
  objectsToApply: CanvasObjectDTO[];
  /** Object IDs whose pending baseVersion should be rebased to canonical server versions. */
  rebaseVersions: Record<string, number>;
  /** Pending object IDs superseded by true remote conflicts (must be dropped from queue). */
  dropPendingIds: string[];
  /** Object IDs overwritten by remote conflicts (history undo/redo must skip them). */
  supersededObjectIds: string[];
  /** Count of genuine conflicts (not already-applied retries) to notify the user. */
  conflictCount: number;
  /** Non-conflict hard rejections (NOT_FOUND, ID_CONFLICT, TYPE_MISMATCH, DOCUMENT_MISMATCH). */
  hardRejections: CanvasOpRejectionDTO[];
}

export function reconcileBatchAck(
  sentOps: readonly CanvasOp[],
  response: ApplyCanvasOpsResponseDTO,
  pendingObjectIds: ReadonlySet<string>,
): AckReconciliationResult {
  const sentByObjectId = new Map<string, CanvasOp>();
  for (const op of sentOps) {
    const id = op.kind === 'CREATE' ? op.object.id : op.objectId;
    sentByObjectId.set(id, op);
  }

  const objectsToApply: CanvasObjectDTO[] = [];
  const rebaseVersions: Record<string, number> = {};
  const dropPendingIds: string[] = [];
  const supersededObjectIds: string[] = [];
  const hardRejections: CanvasOpRejectionDTO[] = [];
  let conflictCount = 0;

  for (const applied of response.appliedObjects) {
    rebaseVersions[applied.id] = applied.version;
    if (!pendingObjectIds.has(applied.id)) {
      objectsToApply.push(applied);
    }
  }

  for (const rej of response.rejected) {
    if (rej.reason === 'VERSION_CONFLICT' && rej.serverObject) {
      const originalOp = sentByObjectId.get(rej.objectId);
      const alreadyApplied = originalOp ? isIntentAlreadyApplied(originalOp, rej.serverObject) : false;

      if (alreadyApplied) {
        // Post-eviction / post-restart retry whose edit is already on server — adopt version quietly.
        rebaseVersions[rej.serverObject.id] = rej.serverObject.version;
        if (!pendingObjectIds.has(rej.serverObject.id)) {
          objectsToApply.push(rej.serverObject);
        }
      } else {
        // True remote conflict: preserve newer server state, never silently overwrite it!
        conflictCount += 1;
        dropPendingIds.push(rej.objectId);
        supersededObjectIds.push(rej.objectId);
        objectsToApply.push(rej.serverObject);
        rebaseVersions[rej.serverObject.id] = rej.serverObject.version;
      }
      continue;
    }

    // Hard rejections (NOT_FOUND, ID_CONFLICT, TYPE_MISMATCH, DOCUMENT_MISMATCH): never blindly retry.
    hardRejections.push(rej);
    dropPendingIds.push(rej.objectId);
    if (rej.serverObject) {
      objectsToApply.push(rej.serverObject);
      supersededObjectIds.push(rej.objectId);
    }
  }

  return {
    objectsToApply,
    rebaseVersions,
    dropPendingIds,
    supersededObjectIds,
    conflictCount,
    hardRejections,
  };
}
