import type { CanvasObjectDTO, CanvasOp } from '@synclayer/shared';
import type { CanvasOpSource, DocumentState } from './types';

function compareZOrder(a: CanvasObjectDTO, b: CanvasObjectDTO): number {
  if (a.zIndex !== b.zIndex) return a.zIndex - b.zIndex;
  const ca = a.createdAt ?? a.updatedAt;
  const cb = b.createdAt ?? b.updatedAt;
  if (ca !== cb) return ca < cb ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function computeZOrder(objectsById: Record<string, CanvasObjectDTO>): string[] {
  return Object.values(objectsById)
    .filter((obj) => obj.deletedAt === null)
    .sort(compareZOrder)
    .map((obj) => obj.id);
}

export function createInitialDocumentState(
  objects: readonly CanvasObjectDTO[],
  revision: number,
): DocumentState {
  const objectsById: Record<string, CanvasObjectDTO> = {};
  for (const obj of objects) {
    objectsById[obj.id] = obj;
  }
  return {
    objectsById,
    zOrder: computeZOrder(objectsById),
    revision,
    localEditCount: 0,
  };
}

export function getNextZIndex(state: DocumentState): number {
  let maxZ = 0;
  for (const id of state.zOrder) {
    const obj = state.objectsById[id];
    if (obj && obj.zIndex > maxZ) maxZ = obj.zIndex;
  }
  return maxZ + 1;
}

export function getActiveObjects(state: DocumentState): CanvasObjectDTO[] {
  const out: CanvasObjectDTO[] = [];
  for (const id of state.zOrder) {
    const obj = state.objectsById[id];
    if (obj && obj.deletedAt === null) out.push(obj);
  }
  return out;
}

/**
 * Pure normalized CanvasOp reducer shared by local tools (6C), undo/redo + autosave
 * ack/delta reconciliation (6D), and future Socket.IO remote ops (Phase 7).
 */
export function applyCanvasOpsToState(
  state: DocumentState,
  ops: readonly CanvasOp[],
  source: CanvasOpSource = 'local',
): DocumentState {
  if (ops.length === 0) return state;

  const nextMap: Record<string, CanvasObjectDTO> = { ...state.objectsById };
  let mutated = false;
  let zOrderDirty = false;
  const nowIso = new Date().toISOString();

  for (const op of ops) {
    if (op.kind === 'CREATE') {
      const obj = op.object;
      nextMap[obj.id] = {
        ...obj,
        revision: state.revision,
        createdById: null,
        updatedById: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      mutated = true;
      zOrderDirty = true;
      continue;
    }

    if (op.kind === 'UPDATE') {
      const existing = nextMap[op.objectId];
      if (!existing) continue;
      if (op.patch.zIndex !== undefined && op.patch.zIndex !== existing.zIndex) {
        zOrderDirty = true;
      }
      nextMap[op.objectId] = {
        ...existing,
        ...op.patch,
        updatedAt: nowIso,
      };
      mutated = true;
      continue;
    }

    if (op.kind === 'DELETE') {
      const existing = nextMap[op.objectId];
      if (!existing || existing.deletedAt !== null) continue;
      nextMap[op.objectId] = {
        ...existing,
        deletedAt: nowIso,
        updatedAt: nowIso,
      };
      mutated = true;
      zOrderDirty = true;
      continue;
    }

    if (op.kind === 'RESTORE') {
      const existing = nextMap[op.objectId];
      if (!existing || existing.deletedAt === null) continue;
      nextMap[op.objectId] = {
        ...existing,
        deletedAt: null,
        updatedAt: nowIso,
      };
      mutated = true;
      zOrderDirty = true;
    }
  }

  if (!mutated) return state;

  return {
    objectsById: nextMap,
    zOrder: zOrderDirty ? computeZOrder(nextMap) : state.zOrder,
    revision: state.revision,
    localEditCount:
      source === 'local' || source === 'undo' || source === 'redo'
        ? state.localEditCount + ops.length
        : state.localEditCount,
  };
}

export type DocumentAction =
  | { type: 'HYDRATE'; objects: readonly CanvasObjectDTO[]; revision: number }
  | { type: 'APPLY_OPS'; ops: readonly CanvasOp[]; source: CanvasOpSource }
  | {
      type: 'APPLY_SERVER_OBJECTS';
      objects: readonly CanvasObjectDTO[];
      revision: number;
      protectedIds?: ReadonlySet<string>;
      versionUpdates?: Record<string, number>;
      preserveRevisionMonotonic?: boolean;
      onlyIfNewerVersion?: boolean;
      advanceRevision?: boolean;
    }
  | {
      type: 'REPLACE_MERGED';
      objectsById: Record<string, CanvasObjectDTO>;
      revision: number;
    };

export function documentReducer(state: DocumentState, action: DocumentAction): DocumentState {
  if (action.type === 'HYDRATE') {
    return createInitialDocumentState(action.objects, action.revision);
  }
  if (action.type === 'APPLY_OPS') {
    return applyCanvasOpsToState(state, action.ops, action.source);
  }
  if (action.type === 'REPLACE_MERGED') {
    return {
      objectsById: action.objectsById,
      zOrder: computeZOrder(action.objectsById),
      revision: action.revision,
      localEditCount: state.localEditCount,
    };
  }

  // APPLY_SERVER_OBJECTS: applies server acks, conflict resolutions, remote broadcasts,
  // or delta sync tombstones without clobbering protected pending edits or newer versions.
  const nextMap: Record<string, CanvasObjectDTO> = { ...state.objectsById };
  let changed = false;
  for (const srvObj of action.objects) {
    if (action.protectedIds?.has(srvObj.id)) continue;
    const existing = nextMap[srvObj.id];
    if (action.onlyIfNewerVersion && existing && srvObj.version < existing.version) {
      continue;
    }
    nextMap[srvObj.id] = srvObj;
    changed = true;
  }

  if (action.versionUpdates) {
    for (const [id, version] of Object.entries(action.versionUpdates)) {
      const existing = nextMap[id];
      if (existing && existing.version < version) {
        nextMap[id] = { ...existing, version };
        changed = true;
      }
    }
  }

  const nextRevision =
    action.advanceRevision === false
      ? state.revision
      : action.preserveRevisionMonotonic === false
        ? action.revision
        : Math.max(state.revision, action.revision);

  if (!changed && nextRevision === state.revision) return state;

  return {
    objectsById: nextMap,
    zOrder: changed ? computeZOrder(nextMap) : state.zOrder,
    revision: nextRevision,
    localEditCount: state.localEditCount,
  };
}
