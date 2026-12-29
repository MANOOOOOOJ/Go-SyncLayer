import {
  validateCanvasObjectPropsByType,
  type BoardVersionObjectSnapshot,
  type BoardVersionReason,
  type BoardVersionSnapshotDTO,
  type CanvasObjectProps,
  type CanvasObjectType,
  type ImageProps,
} from '@synclayer/shared';

export interface ActiveCanvasObjectRow {
  id: string;
  type: CanvasObjectType | string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  zIndex: number;
  propsJson: unknown;
  deletedAt?: Date | null;
}

export function deepEqualJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;

  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqualJson(a[i], b[i])) return false;
    }
    return true;
  }

  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const keysA = Object.keys(recA).filter((k) => recA[k] !== undefined);
  const keysB = Object.keys(recB).filter((k) => recB[k] !== undefined);
  if (keysA.length !== keysB.length) return false;

  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(recB, key)) return false;
    if (!deepEqualJson(recA[key], recB[key])) return false;
  }
  return true;
}

export function buildCompactSnapshot(
  gridEnabled: boolean,
  rows: readonly ActiveCanvasObjectRow[],
): BoardVersionSnapshotDTO {
  const objects: BoardVersionObjectSnapshot[] = rows
    .filter((row) => !row.deletedAt)
    .map((row) => ({
      id: row.id,
      type: row.type as CanvasObjectType,
      x: row.x,
      y: row.y,
      width: row.width,
      height: row.height,
      rotation: row.rotation,
      zIndex: row.zIndex,
      props: row.propsJson as CanvasObjectProps,
    }))
    .sort((a, b) => (a.zIndex !== b.zIndex ? a.zIndex - b.zIndex : a.id.localeCompare(b.id)));

  return {
    schemaVersion: 1,
    gridEnabled,
    objects,
  };
}

export function getSnapshotByteSize(snapshot: BoardVersionSnapshotDTO): number {
  return Buffer.byteLength(JSON.stringify(snapshot), 'utf8');
}

export function hasSnapshotFieldDiff(
  existing: ActiveCanvasObjectRow,
  target: BoardVersionObjectSnapshot,
): boolean {
  return (
    existing.type !== target.type ||
    existing.x !== target.x ||
    existing.y !== target.y ||
    existing.width !== target.width ||
    existing.height !== target.height ||
    existing.rotation !== target.rotation ||
    existing.zIndex !== target.zIndex ||
    !deepEqualJson(existing.propsJson, target.props)
  );
}

/**
 * Deterministic retention pruning:
 *   1. Expects `rows` ordered oldest-first (`createdAt ASC, id ASC`).
 *   2. Evicts oldest `AUTO` rows first.
 *   3. Only evicts oldest non-`AUTO` rows if `AUTO` rows are exhausted.
 *   4. Never evicts any ID listed in `protectedIds` (newly created checkpoint / PRE_RESTORE / RESTORE).
 */
export function selectVersionsToPrune(
  rows: ReadonlyArray<{ id: string; reason: BoardVersionReason | string }>,
  maxPerDocument: number,
  protectedIds: ReadonlySet<string>,
): string[] {
  const excess = rows.length - maxPerDocument;
  if (excess <= 0) return [];

  const toDelete: string[] = [];

  for (const row of rows) {
    if (toDelete.length >= excess) break;
    if (row.reason === 'AUTO' && !protectedIds.has(row.id)) {
      toDelete.push(row.id);
    }
  }

  if (toDelete.length < excess) {
    const selected = new Set(toDelete);
    for (const row of rows) {
      if (toDelete.length >= excess) break;
      if (!protectedIds.has(row.id) && !selected.has(row.id)) {
        toDelete.push(row.id);
        selected.add(row.id);
      }
    }
  }

  return toDelete;
}

/**
 * Returns sorted unique `assetId`s ONLY for snapshot objects strictly validated as IMAGE.
 */
export function collectValidatedImageAssetIds(
  objects: readonly BoardVersionObjectSnapshot[],
): string[] {
  const ids = new Set<string>();
  for (const obj of objects) {
    if (obj.type !== 'IMAGE') continue;
    if (validateCanvasObjectPropsByType('IMAGE', obj.props).success) {
      ids.add((obj.props as ImageProps).assetId);
    }
  }
  return Array.from(ids).sort();
}

export interface VersionDiffResult {
  toCreate: BoardVersionObjectSnapshot[];
  toRestore: BoardVersionObjectSnapshot[];
  toUpdate: BoardVersionObjectSnapshot[];
  toDeleteIds: string[];
  skippedMissingImageIds: string[];
}

/**
 * Computes a monotonic forward diff from live DB rows (active + tombstones) to a version snapshot.
 * Objects referencing `skipMissingAssetIds` are excluded from CREATE/RESTORE/UPDATE so
 * restoration never introduces dangling IMAGE references.
 */
export function computeVersionDiff(
  existingRows: readonly ActiveCanvasObjectRow[],
  targetObjects: readonly BoardVersionObjectSnapshot[],
  options?: { skipMissingAssetIds?: ReadonlySet<string> },
): VersionDiffResult {
  const skipMissing = options?.skipMissingAssetIds ?? new Set<string>();
  const existingById = new Map<string, ActiveCanvasObjectRow>();
  for (const row of existingRows) {
    existingById.set(row.id, row);
  }

  const targetIds = new Set<string>();
  const toCreate: BoardVersionObjectSnapshot[] = [];
  const toRestore: BoardVersionObjectSnapshot[] = [];
  const toUpdate: BoardVersionObjectSnapshot[] = [];
  const skippedMissingImageIds: string[] = [];

  for (const target of targetObjects) {
    targetIds.add(target.id);

    if (target.type === 'IMAGE') {
      const assetId = (target.props as ImageProps).assetId;
      if (skipMissing.has(assetId)) {
        skippedMissingImageIds.push(target.id);
        continue;
      }
    }

    const existing = existingById.get(target.id);
    if (!existing) {
      toCreate.push(target);
      continue;
    }

    if (existing.deletedAt !== null && existing.deletedAt !== undefined) {
      toRestore.push(target);
      continue;
    }

    if (hasSnapshotFieldDiff(existing, target)) {
      toUpdate.push(target);
    }
  }

  const toDeleteIds: string[] = [];
  for (const row of existingRows) {
    const isActive = row.deletedAt === null || row.deletedAt === undefined;
    if (isActive && !targetIds.has(row.id)) {
      toDeleteIds.push(row.id);
    }
  }

  return {
    toCreate,
    toRestore,
    toUpdate,
    toDeleteIds,
    skippedMissingImageIds,
  };
}
