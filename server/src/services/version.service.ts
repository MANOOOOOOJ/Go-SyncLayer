import {
  VERSION_LIMITS,
  boardVersionSnapshotSchema,
  type BoardVersionDetailDTO,
  type BoardVersionReason,
  type BoardVersionSnapshotDTO,
  type BoardVersionSummaryDTO,
  type BoardVersionsListDTO,
  type ImageProps,
  type RestoreBoardVersionResponseDTO,
} from '@synclayer/shared';
import { Prisma } from '../generated/prisma/client.js';
import { getPrismaClient } from '../config/db.js';
import { assertWorkspaceNotArchived } from '../middleware/workspaceAuth.js';
import { getAssetStorage } from '../storage/assetStorage.js';
import { AppError } from '../utils/AppError.js';
import {
  buildCompactSnapshot,
  collectValidatedImageAssetIds,
  computeVersionDiff,
  getSnapshotByteSize,
  selectVersionsToPrune,
} from '../utils/boardVersions.js';
import { toCanvasDocumentDTO, toCanvasObjectDTO } from '../utils/canvasOps.js';
import { logger } from '../utils/logger.js';

const TX_OPTIONS = { maxWait: 10_000, timeout: 20_000 } as const;

const OBJECT_FULL_SELECT = {
  id: true,
  documentId: true,
  type: true,
  x: true,
  y: true,
  width: true,
  height: true,
  rotation: true,
  zIndex: true,
  propsJson: true,
  version: true,
  revision: true,
  createdById: true,
  updatedById: true,
  deletedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

const OBJECT_SNAPSHOT_SELECT = {
  id: true,
  type: true,
  x: true,
  y: true,
  width: true,
  height: true,
  rotation: true,
  zIndex: true,
  propsJson: true,
  deletedAt: true,
} as const;

const VERSION_SUMMARY_SELECT = {
  id: true,
  documentId: true,
  revision: true,
  label: true,
  reason: true,
  objectCount: true,
  createdAt: true,
  createdBy: {
    select: {
      id: true,
      name: true,
      avatarUrl: true,
      jobTitle: true,
    },
  },
} as const;

type VersionSummaryRow = {
  id: string;
  documentId: string;
  revision: number;
  label: string;
  reason: string;
  objectCount: number;
  createdAt: Date;
  createdBy: {
    id: string;
    name: string;
    avatarUrl: string | null;
    jobTitle: string | null;
  } | null;
};

function toVersionSummaryDTO(row: VersionSummaryRow): BoardVersionSummaryDTO {
  return {
    id: row.id,
    documentId: row.documentId,
    revision: row.revision,
    label: row.label,
    reason: row.reason as BoardVersionReason,
    objectCount: row.objectCount,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
}

function parseStoredSnapshot(raw: unknown): BoardVersionSnapshotDTO {
  const parsed = boardVersionSnapshotSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(
      422,
      'INVALID_VERSION_SNAPSHOT',
      'Stored board version snapshot could not be validated.',
    );
  }
  return parsed.data;
}

/**
 * Metadata-only retention pruning executed under `canvas_documents FOR UPDATE`.
 */
export async function pruneDocumentVersionsTx(
  tx: Prisma.TransactionClient,
  documentId: string,
  protectedIds: readonly string[],
): Promise<number> {
  const rows = await tx.boardVersion.findMany({
    where: { documentId },
    select: { id: true, reason: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });

  const idsToDelete = selectVersionsToPrune(
    rows,
    VERSION_LIMITS.MAX_PER_DOCUMENT,
    new Set(protectedIds),
  );
  if (idsToDelete.length === 0) return 0;

  const deleted = await tx.boardVersion.deleteMany({
    where: {
      documentId,
      id: { in: idsToDelete },
    },
  });
  return deleted.count;
}

/**
 * Throttled automatic checkpoint invoked inside `applyCanvasOpsBatch` every 25 accepted revisions.
 * If the serialized snapshot exceeds 5 MB, logs a warning and skips gracefully so autosave never fails.
 */
export async function createAutoCheckpointInTx(
  tx: Prisma.TransactionClient,
  params: {
    documentId: string;
    actorId: string;
    revision: number;
    gridEnabled: boolean;
  },
): Promise<BoardVersionSummaryDTO | null> {
  if (
    params.revision <= 0 ||
    params.revision % VERSION_LIMITS.AUTO_INTERVAL_REVISIONS !== 0
  ) {
    return null;
  }

  const existing = await tx.boardVersion.findFirst({
    where: {
      documentId: params.documentId,
      reason: 'AUTO',
      revision: params.revision,
    },
    select: { id: true },
  });
  if (existing) return null;

  const activeObjects = await tx.canvasObject.findMany({
    where: { documentId: params.documentId, deletedAt: null },
    select: OBJECT_SNAPSHOT_SELECT,
  });

  const snapshot = buildCompactSnapshot(params.gridEnabled, activeObjects);
  const byteSize = getSnapshotByteSize(snapshot);
  if (byteSize > VERSION_LIMITS.MAX_SNAPSHOT_BYTES) {
    logger.warn('Skipping AUTO board version checkpoint: snapshot exceeds max size', {
      documentId: params.documentId,
      revision: params.revision,
      byteSize,
      maxBytes: VERSION_LIMITS.MAX_SNAPSHOT_BYTES,
    });
    return null;
  }

  const created = await tx.boardVersion.create({
    data: {
      documentId: params.documentId,
      createdById: params.actorId,
      revision: params.revision,
      label: `Auto checkpoint (rev ${params.revision})`,
      reason: 'AUTO',
      objectCount: snapshot.objects.length,
      snapshotJson: snapshot as unknown as Prisma.InputJsonValue,
    },
    select: VERSION_SUMMARY_SELECT,
  });

  await pruneDocumentVersionsTx(tx, params.documentId, [created.id]);
  return toVersionSummaryDTO(created);
}

/**
 * Lists version metadata ONLY (never loads `snapshotJson`).
 */
export async function listBoardVersions(
  workspaceId: string,
  docId: string,
): Promise<BoardVersionsListDTO> {
  const db = getPrismaClient();
  const doc = await db.canvasDocument.findFirst({
    where: { id: docId, workspaceId },
    select: { id: true, revision: true },
  });
  if (!doc) {
    throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Canvas document not found.');
  }

  const rows = await db.boardVersion.findMany({
    where: { documentId: doc.id },
    select: VERSION_SUMMARY_SELECT,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: VERSION_LIMITS.MAX_PER_DOCUMENT,
  });

  return {
    versions: rows.map(toVersionSummaryDTO),
    maxPerDocument: VERSION_LIMITS.MAX_PER_DOCUMENT,
    autoIntervalRevisions: VERSION_LIMITS.AUTO_INTERVAL_REVISIONS,
    currentRevision: doc.revision,
  };
}

/**
 * Lazily fetches a single version snapshot for read-only preview.
 * Reports missing image assets gracefully without querying `workspace_assets` if storage is unconfigured.
 */
export async function getBoardVersionDetail(
  workspaceId: string,
  docId: string,
  versionId: string,
): Promise<BoardVersionDetailDTO> {
  const db = getPrismaClient();
  const doc = await db.canvasDocument.findFirst({
    where: { id: docId, workspaceId },
    select: { id: true, revision: true },
  });
  if (!doc) {
    throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Canvas document not found.');
  }

  const row = await db.boardVersion.findFirst({
    where: { id: versionId, documentId: doc.id },
    select: {
      ...VERSION_SUMMARY_SELECT,
      snapshotJson: true,
    },
  });
  if (!row) {
    throw new AppError(404, 'VERSION_NOT_FOUND', 'Board version not found.');
  }

  const snapshot = parseStoredSnapshot(row.snapshotJson);
  const storage = getAssetStorage();
  const storageConfigured = storage !== null;
  const imageAssetIds = collectValidatedImageAssetIds(snapshot.objects);

  let missingAssetIds: string[] = [];
  if (imageAssetIds.length > 0) {
    if (!storageConfigured) {
      missingAssetIds = imageAssetIds;
    } else {
      const foundRows = await db.$queryRaw<Array<{ id: string }>>`
        SELECT "id"
        FROM "public"."workspace_assets"
        WHERE "id" = ANY(${imageAssetIds}::uuid[])
          AND "workspace_id" = ${workspaceId}::uuid
      `;
      const foundSet = new Set(foundRows.map((r) => r.id));
      missingAssetIds = imageAssetIds.filter((id) => !foundSet.has(id));
    }
  }

  return {
    version: toVersionSummaryDTO(row),
    snapshot,
    currentRevision: doc.revision,
    missingAssetIds,
    storageConfigured,
  };
}

/**
 * Captures a named MANUAL checkpoint under `canvas_documents FOR UPDATE` lock.
 */
export async function createManualVersion(
  workspaceId: string,
  docId: string,
  actorId: string,
  isArchived: boolean,
  label: string,
): Promise<BoardVersionSummaryDTO> {
  assertWorkspaceNotArchived({ isArchived });

  const db = getPrismaClient();
  return db.$transaction(async (tx) => {
    // Level 1: Lock parent workspace FOR SHARE first (strict DAG: workspaces -> canvas_documents -> workspace_assets).
    const lockedWs = await tx.$queryRaw<Array<{ is_archived: boolean }>>`
      SELECT "is_archived"
      FROM "public"."workspaces"
      WHERE "id" = ${workspaceId}::uuid
      FOR SHARE
    `;
    const ws = lockedWs[0];
    if (!ws) {
      throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
    }
    assertWorkspaceNotArchived({ isArchived: ws.is_archived });

    // Level 2: Lock parent document row FOR UPDATE.
    const lockedDocs = await tx.$queryRaw<
      Array<{ id: string; title: string; revision: number; grid_enabled: boolean }>
    >`
      SELECT "id", "title", "revision", "grid_enabled"
      FROM "public"."canvas_documents"
      WHERE "id" = ${docId}::uuid AND "workspace_id" = ${workspaceId}::uuid
      FOR UPDATE
    `;
    const doc = lockedDocs[0];
    if (!doc) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Canvas document not found.');
    }

    const activeObjects = await tx.canvasObject.findMany({
      where: { documentId: doc.id, deletedAt: null },
      select: OBJECT_SNAPSHOT_SELECT,
    });

    const snapshot = buildCompactSnapshot(doc.grid_enabled, activeObjects);
    const byteSize = getSnapshotByteSize(snapshot);
    if (byteSize > VERSION_LIMITS.MAX_SNAPSHOT_BYTES) {
      throw new AppError(
        413,
        'VERSION_SNAPSHOT_TOO_LARGE',
        'This board exceeds the 5 MB version snapshot limit.',
      );
    }

    const created = await tx.boardVersion.create({
      data: {
        documentId: doc.id,
        createdById: actorId,
        revision: doc.revision,
        label,
        reason: 'MANUAL',
        objectCount: snapshot.objects.length,
        snapshotJson: snapshot as unknown as Prisma.InputJsonValue,
      },
      select: VERSION_SUMMARY_SELECT,
    });

    await pruneDocumentVersionsTx(tx, doc.id, [created.id]);

    await tx.activityLog.create({
      data: {
        workspaceId,
        actorId,
        action: 'DOCUMENT_EDITED',
        entityType: 'version',
        entityId: created.id,
        summary: `Saved version "${label}" on "${doc.title}" (rev ${doc.revision})`,
        metadataJson: {
          event: 'VERSION_CREATED',
          versionId: created.id,
          revision: doc.revision,
          objectCount: snapshot.objects.length,
          reason: 'MANUAL',
        } as unknown as Prisma.InputJsonValue,
      },
    });

    return toVersionSummaryDTO(created);
  }, TX_OPTIONS);
}

/**
 * Atomically restores a board to a historical snapshot with:
 *   - Deadlock-free lock order: `canvas_documents FOR UPDATE` -> `workspace_assets FOR SHARE` (sorted UUID)
 *   - `expectedRevision` conflict guard (never overwrites newer edits silently)
 *   - Mandatory `PRE_RESTORE` + `RESTORE` checkpoints (both protected from pruning)
 *   - Monotonic forward diff keeping `document.revision` & object `version`s incrementing
 *   - Safe missing IMAGE asset handling (strict 409/503 unless `skipMissingImages: true`)
 */
export async function restoreBoardVersion(
  workspaceId: string,
  docId: string,
  versionId: string,
  actorId: string,
  isArchived: boolean,
  input: { expectedRevision: number; skipMissingImages: boolean },
): Promise<RestoreBoardVersionResponseDTO> {
  assertWorkspaceNotArchived({ isArchived });

  const db = getPrismaClient();
  return db.$transaction(async (tx) => {
    // Level 1: Lock parent workspace FOR SHARE first (strict DAG: workspaces -> canvas_documents -> workspace_assets).
    const lockedWs = await tx.$queryRaw<Array<{ is_archived: boolean }>>`
      SELECT "is_archived"
      FROM "public"."workspaces"
      WHERE "id" = ${workspaceId}::uuid
      FOR SHARE
    `;
    const ws = lockedWs[0];
    if (!ws) {
      throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
    }
    assertWorkspaceNotArchived({ isArchived: ws.is_archived });

    // Level 2: Lock parent document row FOR UPDATE.
    const lockedDocs = await tx.$queryRaw<
      Array<{ id: string; title: string; revision: number; grid_enabled: boolean }>
    >`
      SELECT "id", "title", "revision", "grid_enabled"
      FROM "public"."canvas_documents"
      WHERE "id" = ${docId}::uuid AND "workspace_id" = ${workspaceId}::uuid
      FOR UPDATE
    `;
    const doc = lockedDocs[0];
    if (!doc) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Canvas document not found.');
    }

    if (doc.revision !== input.expectedRevision) {
      throw new AppError(
        409,
        'VERSION_RESTORE_CONFLICT',
        'Newer edits were saved to this board. Sync the latest board before restoring.',
        {
          expectedRevision: input.expectedRevision,
          currentRevision: doc.revision,
        },
      );
    }

    const target = await tx.boardVersion.findFirst({
      where: { id: versionId, documentId: doc.id },
      select: {
        id: true,
        revision: true,
        label: true,
        snapshotJson: true,
      },
    });
    if (!target) {
      throw new AppError(404, 'VERSION_NOT_FOUND', 'Board version not found.');
    }

    const snapshot = parseStoredSnapshot(target.snapshotJson);
    const existingRows = await tx.canvasObject.findMany({
      where: { documentId: doc.id },
      select: OBJECT_SNAPSHOT_SELECT,
    });

    // Lock candidate IMAGE assets strictly AFTER `canvas_documents`, sorted ascending by UUID.
    const storage = getAssetStorage();
    const sortedAssetIds = collectValidatedImageAssetIds(snapshot.objects);
    const missingAssetIds = new Set<string>();

    if (sortedAssetIds.length > 0) {
      if (storage === null) {
        if (!input.skipMissingImages) {
          throw new AppError(
            503,
            'STORAGE_NOT_CONFIGURED',
            'Image storage is not configured on this server; historical images cannot be verified for restore.',
            { missingAssetIds: sortedAssetIds },
          );
        }
        for (const id of sortedAssetIds) {
          missingAssetIds.add(id);
        }
      } else {
        const lockedAssets = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id"
          FROM "public"."workspace_assets"
          WHERE "id" = ANY(${sortedAssetIds}::uuid[])
            AND "workspace_id" = ${workspaceId}::uuid
          ORDER BY "id" ASC
          FOR SHARE
        `;
        const verified = new Set(lockedAssets.map((r) => r.id));
        for (const id of sortedAssetIds) {
          if (!verified.has(id)) {
            missingAssetIds.add(id);
          }
        }

        if (missingAssetIds.size > 0 && !input.skipMissingImages) {
          const missingObjectIds = snapshot.objects
            .filter(
              (obj) =>
                obj.type === 'IMAGE' && missingAssetIds.has((obj.props as ImageProps).assetId),
            )
            .map((obj) => obj.id);
          throw new AppError(
            409,
            'MISSING_VERSION_ASSETS',
            `${missingAssetIds.size} historical image asset${missingAssetIds.size === 1 ? ' is' : 's are'} no longer available. Confirm restoring without missing images to continue.`,
            {
              missingAssetIds: Array.from(missingAssetIds),
              missingObjectIds,
            },
          );
        }
      }
    }

    const diff = computeVersionDiff(existingRows, snapshot.objects, {
      skipMissingAssetIds: missingAssetIds,
    });
    const hasGridChange = doc.grid_enabled !== snapshot.gridEnabled;
    const hasObjectChange =
      diff.toCreate.length +
        diff.toRestore.length +
        diff.toUpdate.length +
        diff.toDeleteIds.length >
      0;

    if (!hasGridChange && !hasObjectChange) {
      const currentDoc = await tx.canvasDocument.findUniqueOrThrow({
        where: { id: doc.id },
        select: {
          id: true,
          workspaceId: true,
          title: true,
          gridEnabled: true,
          viewportJson: true,
          revision: true,
          updatedAt: true,
        },
      });
      const activeRows = await tx.canvasObject.findMany({
        where: { documentId: doc.id, deletedAt: null },
        orderBy: [{ zIndex: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        select: OBJECT_FULL_SELECT,
      });
      return {
        restoredVersion: null,
        preRestoreVersion: null,
        document: toCanvasDocumentDTO(currentDoc),
        objects: activeRows.map(toCanvasObjectDTO),
        skippedMissingImageIds: diff.skippedMissingImageIds,
        noOp: true,
      };
    }

    // 1. Capture PRE_RESTORE safety checkpoint of live board BEFORE mutating anything.
    const preRestoreSnapshot = buildCompactSnapshot(doc.grid_enabled, existingRows);
    const preLabel = `Before restore to "${target.label}" (rev ${target.revision})`.slice(
      0,
      VERSION_LIMITS.MAX_LABEL_LENGTH,
    );
    const preRestore = await tx.boardVersion.create({
      data: {
        documentId: doc.id,
        createdById: actorId,
        revision: doc.revision,
        label: preLabel,
        reason: 'PRE_RESTORE',
        objectCount: preRestoreSnapshot.objects.length,
        snapshotJson: preRestoreSnapshot as unknown as Prisma.InputJsonValue,
      },
      select: VERSION_SUMMARY_SELECT,
    });

    // 2. Apply monotonic forward diff ops.
    const nextRevision = doc.revision + 1;

    if (diff.toCreate.length > 0) {
      await tx.canvasObject.createMany({
        data: diff.toCreate.map((obj) => ({
          id: obj.id,
          documentId: doc.id,
          type: obj.type,
          x: obj.x,
          y: obj.y,
          width: obj.width,
          height: obj.height,
          rotation: obj.rotation,
          zIndex: obj.zIndex,
          propsJson: obj.props as unknown as Prisma.InputJsonValue,
          version: 1,
          revision: nextRevision,
          createdById: actorId,
          updatedById: actorId,
          deletedAt: null,
        })),
      });
    }

    for (const obj of diff.toRestore) {
      await tx.canvasObject.update({
        where: { id: obj.id },
        data: {
          type: obj.type,
          x: obj.x,
          y: obj.y,
          width: obj.width,
          height: obj.height,
          rotation: obj.rotation,
          zIndex: obj.zIndex,
          propsJson: obj.props as unknown as Prisma.InputJsonValue,
          deletedAt: null,
          version: { increment: 1 },
          revision: nextRevision,
          updatedById: actorId,
        },
      });
    }

    for (const obj of diff.toUpdate) {
      await tx.canvasObject.update({
        where: { id: obj.id },
        data: {
          type: obj.type,
          x: obj.x,
          y: obj.y,
          width: obj.width,
          height: obj.height,
          rotation: obj.rotation,
          zIndex: obj.zIndex,
          propsJson: obj.props as unknown as Prisma.InputJsonValue,
          version: { increment: 1 },
          revision: nextRevision,
          updatedById: actorId,
        },
      });
    }

    if (diff.toDeleteIds.length > 0) {
      await tx.canvasObject.updateMany({
        where: {
          documentId: doc.id,
          id: { in: diff.toDeleteIds },
        },
        data: {
          deletedAt: new Date(),
          version: { increment: 1 },
          revision: nextRevision,
          updatedById: actorId,
        },
      });
    }

    const updatedDoc = await tx.canvasDocument.update({
      where: { id: doc.id },
      data: {
        revision: nextRevision,
        gridEnabled: snapshot.gridEnabled,
      },
      select: {
        id: true,
        workspaceId: true,
        title: true,
        gridEnabled: true,
        viewportJson: true,
        revision: true,
        updatedAt: true,
      },
    });

    const resultingActiveRows = await tx.canvasObject.findMany({
      where: { documentId: doc.id, deletedAt: null },
      orderBy: [{ zIndex: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      select: OBJECT_FULL_SELECT,
    });

    // 3. Record RESTORE checkpoint reflecting the resulting live board state.
    const restoredSnapshot = buildCompactSnapshot(updatedDoc.gridEnabled, resultingActiveRows);
    const restoreLabel = `Restored "${target.label}" (rev ${target.revision})`.slice(
      0,
      VERSION_LIMITS.MAX_LABEL_LENGTH,
    );
    const restored = await tx.boardVersion.create({
      data: {
        documentId: doc.id,
        createdById: actorId,
        revision: nextRevision,
        label: restoreLabel,
        reason: 'RESTORE',
        objectCount: restoredSnapshot.objects.length,
        snapshotJson: restoredSnapshot as unknown as Prisma.InputJsonValue,
      },
      select: VERSION_SUMMARY_SELECT,
    });

    // 4. Prune old rows while protecting BOTH PRE_RESTORE and RESTORE created in this tx.
    await pruneDocumentVersionsTx(tx, doc.id, [preRestore.id, restored.id]);

    // 5. Log restore activity.
    await tx.activityLog.create({
      data: {
        workspaceId,
        actorId,
        action: 'DOCUMENT_EDITED',
        entityType: 'version',
        entityId: restored.id,
        summary: `Restored board "${doc.title}" to "${target.label}" (rev ${target.revision})`,
        metadataJson: {
          event: 'VERSION_RESTORED',
          targetVersionId: target.id,
          preRestoreVersionId: preRestore.id,
          restoreVersionId: restored.id,
          previousRevision: doc.revision,
          nextRevision,
          counts: {
            created: diff.toCreate.length,
            restored: diff.toRestore.length,
            updated: diff.toUpdate.length,
            deleted: diff.toDeleteIds.length,
          },
          skippedMissingImageIds: diff.skippedMissingImageIds,
        } as unknown as Prisma.InputJsonValue,
      },
    });

    return {
      restoredVersion: toVersionSummaryDTO(restored),
      preRestoreVersion: toVersionSummaryDTO(preRestore),
      document: toCanvasDocumentDTO(updatedDoc),
      objects: resultingActiveRows.map(toCanvasObjectDTO),
      skippedMissingImageIds: diff.skippedMissingImageIds,
      noOp: false,
    };
  }, TX_OPTIONS);
}
