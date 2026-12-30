import type { CanvasObjectDTO, CanvasOp } from '@synclayer/shared';

export const MAX_HISTORY_ENTRIES = 100;

export interface HistoryEntry {
  id: string;
  label: string;
  forwardOps: CanvasOp[];
  inverseOps: CanvasOp[];
  timestamp: number;
}

export interface HistoryState {
  undoStack: HistoryEntry[];
  redoStack: HistoryEntry[];
  /** Tracks object IDs superseded by remote conflicts so undo/redo never clobbers newer server state. */
  supersededObjectIds: Set<string>;
}

export function createHistoryState(): HistoryState {
  return {
    undoStack: [],
    redoStack: [],
    supersededObjectIds: new Set(),
  };
}

function makeHistoryId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `h_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

/**
 * Computes symmetric inverse CanvasOps using the pre-edit snapshot in `beforeObjects`.
 * Captures only mutated keys on UPDATE so unrelated fields updated elsewhere remain untouched.
 */
export function buildInverseOps(
  beforeObjects: Record<string, CanvasObjectDTO>,
  forwardOps: readonly CanvasOp[],
): CanvasOp[] {
  const inverse: CanvasOp[] = [];

  for (let i = forwardOps.length - 1; i >= 0; i--) {
    const op = forwardOps[i]!;
    if (op.kind === 'CREATE') {
      inverse.push({
        kind: 'DELETE',
        objectId: op.object.id,
        baseVersion: 1,
      });
      continue;
    }

    if (op.kind === 'UPDATE') {
      const before = beforeObjects[op.objectId];
      if (!before) continue;
      const beforePatch: Extract<CanvasOp, { kind: 'UPDATE' }>['patch'] = {};
      if (op.patch.x !== undefined) beforePatch.x = before.x;
      if (op.patch.y !== undefined) beforePatch.y = before.y;
      if (op.patch.width !== undefined) beforePatch.width = before.width;
      if (op.patch.height !== undefined) beforePatch.height = before.height;
      if (op.patch.rotation !== undefined) beforePatch.rotation = before.rotation;
      if (op.patch.zIndex !== undefined) beforePatch.zIndex = before.zIndex;
      if (op.patch.props !== undefined) beforePatch.props = before.props;
      inverse.push({
        kind: 'UPDATE',
        objectId: op.objectId,
        baseVersion: before.version,
        patch: beforePatch,
      });
      continue;
    }

    if (op.kind === 'DELETE') {
      const before = beforeObjects[op.objectId];
      if (!before || before.deletedAt !== null) continue;
      inverse.push({
        kind: 'RESTORE',
        objectId: op.objectId,
        baseVersion: before.version,
      });
      continue;
    }

    if (op.kind === 'RESTORE') {
      const before = beforeObjects[op.objectId];
      if (!before || before.deletedAt === null) continue;
      inverse.push({
        kind: 'DELETE',
        objectId: op.objectId,
        baseVersion: before.version,
      });
    }
  }

  return inverse;
}

export function pushHistoryEntry(
  history: HistoryState,
  beforeObjects: Record<string, CanvasObjectDTO>,
  forwardOps: readonly CanvasOp[],
  label = 'Canvas edit',
): HistoryState {
  const inverseOps = buildInverseOps(beforeObjects, forwardOps);
  if (inverseOps.length === 0) return history;

  // A new local edit clears superseded flags for objects the user intentionally edits again.
  const nextSuperseded = new Set(history.supersededObjectIds);
  for (const op of forwardOps) {
    const id = op.kind === 'CREATE' ? op.object.id : op.objectId;
    nextSuperseded.delete(id);
  }

  const nextUndo = [
    ...history.undoStack,
    {
      id: makeHistoryId(),
      label,
      forwardOps: forwardOps.slice(),
      inverseOps,
      timestamp: Date.now(),
    },
  ];
  if (nextUndo.length > MAX_HISTORY_ENTRIES) {
    nextUndo.splice(0, nextUndo.length - MAX_HISTORY_ENTRIES);
  }

  return {
    undoStack: nextUndo,
    redoStack: [],
    supersededObjectIds: nextSuperseded,
  };
}

export function markObjectsSuperseded(
  history: HistoryState,
  objectIds: readonly string[],
): HistoryState {
  if (objectIds.length === 0) return history;
  const nextSuperseded = new Set(history.supersededObjectIds);
  for (const id of objectIds) {
    nextSuperseded.add(id);
  }
  return {
    ...history,
    supersededObjectIds: nextSuperseded,
  };
}

/** Returns every object ID currently referenced by local undo or redo entries. */
export function getHistoryObjectIds(history: HistoryState): Set<string> {
  const ids = new Set<string>();
  for (const entry of history.undoStack) {
    for (const op of entry.forwardOps) {
      ids.add(op.kind === 'CREATE' ? op.object.id : op.objectId);
    }
    for (const op of entry.inverseOps) {
      ids.add(op.kind === 'CREATE' ? op.object.id : op.objectId);
    }
  }
  for (const entry of history.redoStack) {
    for (const op of entry.forwardOps) {
      ids.add(op.kind === 'CREATE' ? op.object.id : op.objectId);
    }
    for (const op of entry.inverseOps) {
      ids.add(op.kind === 'CREATE' ? op.object.id : op.objectId);
    }
  }
  return ids;
}

/**
 * Re-binds history ops to each object's live `version` right before dispatching.
 * - Converts redo `CREATE` for an existing soft-deleted row into `RESTORE` (preserving UUID).
 * - Skips objects superseded by remote conflicts so undo/redo never silently overwrites newer server state.
 */
export function materializeHistoryOps(
  ops: readonly CanvasOp[],
  liveObjects: Record<string, CanvasObjectDTO>,
  supersededObjectIds: ReadonlySet<string>,
  serverKnownIds?: ReadonlySet<string>,
): { opsToApply: CanvasOp[]; skippedObjectIds: string[] } {
  const opsToApply: CanvasOp[] = [];
  const skippedObjectIds: string[] = [];

  for (const op of ops) {
    const targetId = op.kind === 'CREATE' ? op.object.id : op.objectId;
    if (supersededObjectIds.has(targetId)) {
      skippedObjectIds.push(targetId);
      continue;
    }

    const live = liveObjects[targetId];

    if (op.kind === 'CREATE') {
      if (live && live.deletedAt !== null && serverKnownIds?.has(live.id)) {
        opsToApply.push({
          kind: 'RESTORE',
          objectId: live.id,
          baseVersion: live.version,
        });
      } else if (!live || live.deletedAt !== null) {
        // Object never reached server (e.g. cancelled in autosave coalescing), so re-CREATE.
        opsToApply.push(op);
      }
      continue;
    }

    if (!live) {
      skippedObjectIds.push(targetId);
      continue;
    }

    opsToApply.push({
      ...op,
      baseVersion: live.version,
    });
  }

  return { opsToApply, skippedObjectIds };
}

export function popUndo(
  history: HistoryState,
  liveObjects: Record<string, CanvasObjectDTO>,
  serverKnownIds?: ReadonlySet<string>,
): { nextHistory: HistoryState; opsToApply: CanvasOp[]; skippedObjectIds: string[] } {
  if (history.undoStack.length === 0) {
    return { nextHistory: history, opsToApply: [], skippedObjectIds: [] };
  }
  const entry = history.undoStack[history.undoStack.length - 1]!;
  const { opsToApply, skippedObjectIds } = materializeHistoryOps(
    entry.inverseOps,
    liveObjects,
    history.supersededObjectIds,
    serverKnownIds,
  );
  return {
    nextHistory: {
      undoStack: history.undoStack.slice(0, -1),
      redoStack: [...history.redoStack, entry],
      supersededObjectIds: history.supersededObjectIds,
    },
    opsToApply,
    skippedObjectIds,
  };
}

export function popRedo(
  history: HistoryState,
  liveObjects: Record<string, CanvasObjectDTO>,
  serverKnownIds?: ReadonlySet<string>,
): { nextHistory: HistoryState; opsToApply: CanvasOp[]; skippedObjectIds: string[] } {
  if (history.redoStack.length === 0) {
    return { nextHistory: history, opsToApply: [], skippedObjectIds: [] };
  }
  const entry = history.redoStack[history.redoStack.length - 1]!;
  const { opsToApply, skippedObjectIds } = materializeHistoryOps(
    entry.forwardOps,
    liveObjects,
    history.supersededObjectIds,
    serverKnownIds,
  );
  return {
    nextHistory: {
      undoStack: [...history.undoStack, entry],
      redoStack: history.redoStack.slice(0, -1),
      supersededObjectIds: history.supersededObjectIds,
    },
    opsToApply,
    skippedObjectIds,
  };
}
