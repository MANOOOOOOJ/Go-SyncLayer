import {
  canvasObjectCreateSchema,
  type CanvasObjectDTO,
  type CanvasOp,
} from '@synclayer/shared';

export const CLIPBOARD_STORAGE_PREFIX = 'sl_canvas_clipboard_v2:';

interface ClipboardPayload {
  version: 2;
  workspaceId: string;
  objects: CanvasObjectDTO[];
}

export function getClipboardStorageKey(workspaceId: string): string {
  return `${CLIPBOARD_STORAGE_PREFIX}${workspaceId}`;
}

function makeUuid(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        const v = c === 'x' ? r : (r & 0x3) | 0x8;
        return v.toString(16);
      });
}

export function getObjectGroupId(obj: CanvasObjectDTO): string | undefined {
  const g = (obj.props as { groupId?: unknown }).groupId;
  return typeof g === 'string' && g.length > 0 ? g : undefined;
}

/**
 * Expands a set of selected object IDs to include every active member sharing a `groupId`.
 */
export function expandSelectionWithGroups(
  ids: readonly string[],
  objectsById: Record<string, CanvasObjectDTO>,
): string[] {
  const selected = new Set<string>();
  const groups = new Set<string>();

  for (const id of ids) {
    const obj = objectsById[id];
    if (!obj || obj.deletedAt !== null) continue;
    selected.add(id);
    const gid = getObjectGroupId(obj);
    if (gid) groups.add(gid);
  }

  if (groups.size > 0) {
    for (const obj of Object.values(objectsById)) {
      if (obj.deletedAt !== null) continue;
      const gid = getObjectGroupId(obj);
      if (gid && groups.has(gid)) {
        selected.add(obj.id);
      }
    }
  }

  return Array.from(selected);
}

/**
 * Shift-click toggles an entire group together (or a single ungrouped object).
 */
export function toggleSelectionWithGroups(
  currentIds: readonly string[],
  clickedId: string,
  objectsById: Record<string, CanvasObjectDTO>,
): string[] {
  const clicked = objectsById[clickedId];
  if (!clicked || clicked.deletedAt !== null) return currentIds.slice();

  const unit = expandSelectionWithGroups([clickedId], objectsById);
  const unitSet = new Set(unit);
  const allSelected = unit.every((id) => currentIds.includes(id));

  if (allSelected) {
    return currentIds.filter((id) => !unitSet.has(id));
  }
  return expandSelectionWithGroups([...currentIds, ...unit], objectsById);
}

export interface GroupSelectionInfo {
  canGroup: boolean;
  canUngroup: boolean;
  uniqueGroupIds: string[];
}

export function getSelectedGroupInfo(
  selectedIds: readonly string[],
  objectsById: Record<string, CanvasObjectDTO>,
): GroupSelectionInfo {
  const validObjs = selectedIds
    .map((id) => objectsById[id])
    .filter((o): o is CanvasObjectDTO => Boolean(o && o.deletedAt === null));

  const groupSet = new Set<string>();
  let ungroupedCount = 0;

  for (const obj of validObjs) {
    const gid = getObjectGroupId(obj);
    if (gid) groupSet.add(gid);
    else ungroupedCount += 1;
  }

  const uniqueGroupIds = Array.from(groupSet);
  const alreadySingleGroup =
    validObjs.length >= 2 && ungroupedCount === 0 && uniqueGroupIds.length === 1;

  return {
    canGroup: validObjs.length >= 2 && !alreadySingleGroup,
    canUngroup: uniqueGroupIds.length > 0,
    uniqueGroupIds,
  };
}

/**
 * Returns one atomic batch of UPDATE ops assigning a fresh shared `groupId`.
 */
export function buildGroupOps(
  selectedIds: readonly string[],
  objectsById: Record<string, CanvasObjectDTO>,
): { groupId: string; ops: CanvasOp[] } | null {
  const validObjs = selectedIds
    .map((id) => objectsById[id])
    .filter((o): o is CanvasObjectDTO => Boolean(o && o.deletedAt === null));
  if (validObjs.length < 2) return null;

  const groupId = makeUuid();
  const ops: CanvasOp[] = validObjs.map((obj) => ({
    kind: 'UPDATE',
    objectId: obj.id,
    baseVersion: obj.version,
    patch: {
      props: { ...obj.props, groupId },
    },
  }));
  return { groupId, ops };
}

/**
 * Returns one atomic batch of UPDATE ops removing `groupId` while preserving geometry and styles.
 */
export function buildUngroupOps(
  selectedIds: readonly string[],
  objectsById: Record<string, CanvasObjectDTO>,
): CanvasOp[] {
  const ops: CanvasOp[] = [];
  for (const id of selectedIds) {
    const obj = objectsById[id];
    if (!obj || obj.deletedAt !== null) continue;
    if (!getObjectGroupId(obj)) continue;
    const nextProps = { ...obj.props };
    delete (nextProps as { groupId?: string }).groupId;
    ops.push({
      kind: 'UPDATE',
      objectId: obj.id,
      baseVersion: obj.version,
      patch: { props: nextProps },
    });
  }
  return ops;
}

export function serializeClipboardObjects(
  selectedIds: readonly string[],
  objectsById: Record<string, CanvasObjectDTO>,
  workspaceId: string,
): string | null {
  const expanded = expandSelectionWithGroups(selectedIds, objectsById);
  const objects = expanded
    .map((id) => objectsById[id])
    .filter((o): o is CanvasObjectDTO => Boolean(o && o.deletedAt === null));
  if (objects.length === 0) return null;
  const payload: ClipboardPayload = { version: 2, workspaceId, objects };
  return JSON.stringify(payload);
}

/**
 * Validates raw clipboard JSON against `@synclayer/shared`'s strict discriminated-union
 * `canvasObjectCreateSchema` AND verifies `workspaceId` matches the active workspace so
 * stale `IMAGE` asset references or private content never cross workspace boundaries.
 */
export function parseAndValidateClipboard(
  raw: string | null,
  targetWorkspaceId: string,
): CanvasObjectDTO[] {
  if (!raw || !targetWorkspaceId) return [];
  try {
    const parsed = JSON.parse(raw) as Partial<ClipboardPayload>;
    if (
      parsed.version !== 2 ||
      parsed.workspaceId !== targetWorkspaceId ||
      !Array.isArray(parsed.objects) ||
      parsed.objects.length === 0
    ) {
      return [];
    }
    const valid: CanvasObjectDTO[] = [];
    for (const candidate of parsed.objects.slice(0, 100)) {
      if (!candidate || typeof candidate !== 'object') continue;
      const check = canvasObjectCreateSchema.safeParse({
        id: candidate.id,
        documentId: candidate.documentId,
        type: candidate.type,
        x: candidate.x,
        y: candidate.y,
        width: candidate.width,
        height: candidate.height,
        rotation: candidate.rotation ?? 0,
        zIndex: candidate.zIndex ?? 0,
        props: candidate.props,
        version: 1,
        deletedAt: null,
      });
      if (check.success) {
        valid.push({
          ...check.data,
          revision: 0,
          createdById: null,
          updatedById: null,
          updatedAt: new Date().toISOString(),
        });
      }
    }
    return valid;
  } catch {
    return [];
  }
}

/**
 * Instantiates cloned CREATE ops with fresh object UUIDs and remapped fresh group UUIDs
 * so duplicated/pasted groups stay grouped together without linking back to originals.
 */
export function instantiateClipboardOps(
  sourceObjects: readonly CanvasObjectDTO[],
  targetDocumentId: string,
  startZIndex: number,
  offset: { x: number; y: number } = { x: 28, y: 28 },
): { ops: CanvasOp[]; createdIds: string[] } {
  const groupRemap = new Map<string, string>();
  const ops: CanvasOp[] = [];
  const createdIds: string[] = [];
  let nextZ = startZIndex;

  for (const src of sourceObjects) {
    const newId = makeUuid();
    const oldGroupId = getObjectGroupId(src);
    let nextGroupId: string | undefined;
    if (oldGroupId) {
      nextGroupId = groupRemap.get(oldGroupId);
      if (!nextGroupId) {
        nextGroupId = makeUuid();
        groupRemap.set(oldGroupId, nextGroupId);
      }
    }

    const nextProps = nextGroupId ? { ...src.props, groupId: nextGroupId } : { ...src.props };

    const validated = canvasObjectCreateSchema.safeParse({
      id: newId,
      documentId: targetDocumentId,
      type: src.type,
      x: Math.round((src.x + offset.x) * 10) / 10,
      y: Math.round((src.y + offset.y) * 10) / 10,
      width: src.width,
      height: src.height,
      rotation: src.rotation,
      zIndex: nextZ++,
      props: nextProps,
      version: 1,
      deletedAt: null,
    });

    if (validated.success) {
      ops.push({ kind: 'CREATE', object: validated.data });
      createdIds.push(newId);
    }
  }

  return { ops, createdIds };
}

export function saveClipboardSession(workspaceId: string, serialized: string): void {
  try {
    sessionStorage.setItem(getClipboardStorageKey(workspaceId), serialized);
  } catch {
    // Ignore storage quota errors; in-memory clipboard still holds payload.
  }
}

export function loadClipboardSession(workspaceId: string): string | null {
  if (!workspaceId) return null;
  try {
    return sessionStorage.getItem(getClipboardStorageKey(workspaceId));
  } catch {
    return null;
  }
}

export function clearClipboardSession(workspaceId: string): void {
  if (!workspaceId) return;
  try {
    sessionStorage.removeItem(getClipboardStorageKey(workspaceId));
  } catch {
    // Ignore storage errors.
  }
}
