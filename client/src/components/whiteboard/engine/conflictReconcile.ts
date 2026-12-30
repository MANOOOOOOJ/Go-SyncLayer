import type {
  ApplyCanvasOpsResponseDTO,
  CanvasObjectDTO,
  CanvasOp,
  CanvasOpRejectionDTO,
} from '@synclayer/shared';

export interface AckReconciliationResult {
  /** Canonical server objects safe to write into document state (excludes newer pending local edits). */
  objectsToApply: CanvasObjectDTO[];
  /** Object IDs whose pending baseVersion should be rebased to canonical server versions. */
  rebaseVersions: Record<string, number>;
  /** Pending object IDs superseded by conflicts or hard rejections (must be dropped from queue). */
  dropPendingIds: string[];
  /** Object IDs overwritten or conflicted on server (history undo/redo must skip them). */
  supersededObjectIds: string[];
  /** Count of version conflicts (never quietly adopted under Phase 7C C1). */
  conflictCount: number;
  /** Non-conflict hard rejections (NOT_FOUND, ID_CONFLICT, TYPE_MISMATCH, DOCUMENT_MISMATCH, ASSET_NOT_FOUND, INVALID_OP). */
  hardRejections: CanvasOpRejectionDTO[];
}

/**
 * Reconciles a server batch acknowledgement (Socket.IO or REST) against pending local edits.
 *
 * Phase 7C Revision 4.1 (C1 + D1):
 * - Durable `canvas_op_batches` handles exact replays inside the 24-hour receipt window (`replayed: true`).
 * - Once a receipt expires (or on a genuine concurrent conflict), EVERY `VERSION_CONFLICT` on
 *   `UPDATE`, `DELETE`, or `RESTORE` preserves canonical server state, supersedes local history,
 *   and increments `conflictCount` — ZERO quiet adoption that could mask `VERSION_RESTORED` or sibling-tab edits.
 * - `ID_CONFLICT` on `CREATE` (failed D1 normalized equivalence) likewise preserves canonical
 *   server state (when same-doc), drops the retry, and supersedes affected history.
 */
export function reconcileBatchAck(
  _sentOps: readonly CanvasOp[],
  response: ApplyCanvasOpsResponseDTO,
  pendingObjectIds: ReadonlySet<string>,
): AckReconciliationResult {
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
    if (rej.reason === 'VERSION_CONFLICT') {
      conflictCount += 1;
      dropPendingIds.push(rej.objectId);
      supersededObjectIds.push(rej.objectId);
      if (rej.serverObject) {
        objectsToApply.push(rej.serverObject);
        rebaseVersions[rej.serverObject.id] = rej.serverObject.version;
      }
      continue;
    }

    // Hard rejections (ID_CONFLICT, NOT_FOUND, TYPE_MISMATCH, DOCUMENT_MISMATCH, ASSET_NOT_FOUND, INVALID_OP):
    // never blindly retry. Preserve canonical same-doc serverObject when present.
    hardRejections.push(rej);
    dropPendingIds.push(rej.objectId);
    if (rej.serverObject) {
      objectsToApply.push(rej.serverObject);
      rebaseVersions[rej.serverObject.id] = rej.serverObject.version;
      supersededObjectIds.push(rej.objectId);
    } else if (rej.reason === 'NOT_FOUND' || rej.reason === 'ID_CONFLICT') {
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
