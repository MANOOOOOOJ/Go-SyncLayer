import {
  VERSION_LIMITS,
  hasWorkspacePermission,
  validateCanvasObjectPropsByType,
  type ApplyCanvasOpsRequestDTO,
  type ApplyCanvasOpsResponseDTO,
  type CanvasDocumentDTO,
  type CanvasObjectDTO,
  type CanvasObjectType,
  type CanvasOpRejectionDTO,
  type CanvasViewport,
  type DocumentSnapshotDTO,
  type ImageProps,
  type WorkspaceRole,
  type WorkspaceVisibility,
} from '@synclayer/shared';
import { Prisma } from '../generated/prisma/client.js';
import { getPrismaClient } from '../config/db.js';
import { assertWorkspaceNotArchived } from '../middleware/workspaceAuth.js';
import { getAssetStorage } from '../storage/assetStorage.js';
import { AppError } from '../utils/AppError.js';
import {
  BatchIdempotencyCache,
  buildBatchActivityMeta,
  toCanvasDocumentDTO,
  toCanvasObjectDTO,
  type BatchMutationCounts,
} from '../utils/canvasOps.js';
import { createAutoCheckpointInTx } from './version.service.js';

const TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 } as const;

export const batchIdempotencyCache = new BatchIdempotencyCache(500, 10 * 60 * 1000);

const OBJECT_SELECT = {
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

const DOCUMENT_SELECT = {
  id: true,
  workspaceId: true,
  title: true,
  gridEnabled: true,
  viewportJson: true,
  revision: true,
  updatedAt: true,
} as const;

function buildBatchCacheKey(documentId: string, actorId: string, clientBatchId: string): string {
  return `${documentId}:${actorId}:${clientBatchId}`;
}

export async function getDocumentSnapshot(
  workspace: {
    id: string;
    name: string;
    visibility: WorkspaceVisibility;
    isArchived: boolean;
  },
  docId: string,
  role: WorkspaceRole | null,
  sinceRevision?: number,
): Promise<DocumentSnapshotDTO> {
  const db = getPrismaClient();

  const doc = await db.canvasDocument.findFirst({
    where: { id: docId, workspaceId: workspace.id },
    select: DOCUMENT_SELECT,
  });

  if (!doc) {
    throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Canvas document not found.');
  }

  const isDelta = sinceRevision !== undefined;
  const rows = await db.canvasObject.findMany({
    where: isDelta
      ? { documentId: doc.id, revision: { gt: sinceRevision } }
      : { documentId: doc.id, deletedAt: null },
    orderBy: isDelta
      ? [{ revision: 'asc' }, { zIndex: 'asc' }, { createdAt: 'asc' }]
      : [{ zIndex: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    select: OBJECT_SELECT,
  });

  const canWrite =
    !workspace.isArchived && hasWorkspacePermission(role, 'canvas:write', workspace.visibility);

  return {
    document: toCanvasDocumentDTO(doc),
    objects: rows.map(toCanvasObjectDTO),
    isDelta,
    sinceRevision: isDelta ? sinceRevision : null,
    workspace: {
      id: workspace.id,
      name: workspace.name,
      visibility: workspace.visibility,
      isArchived: workspace.isArchived,
      myRole: role,
      canWrite,
    },
  };
}

export async function updateDocumentMetadata(
  workspaceId: string,
  docId: string,
  actorId: string,
  isArchived: boolean,
  patch: {
    title?: string;
    gridEnabled?: boolean;
    viewport?: CanvasViewport | null;
  },
): Promise<CanvasDocumentDTO> {
  assertWorkspaceNotArchived({ isArchived });

  const db = getPrismaClient();
  const updated = await db.$transaction(async (tx) => {
    const existing = await tx.canvasDocument.findFirst({
      where: { id: docId, workspaceId },
      select: { id: true, title: true },
    });

    if (!existing) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Canvas document not found.');
    }

    const data: Prisma.CanvasDocumentUpdateInput = {};
    if (patch.title !== undefined) data.title = patch.title;
    if (patch.gridEnabled !== undefined) data.gridEnabled = patch.gridEnabled;
    if (patch.viewport !== undefined) {
      data.viewportJson =
        patch.viewport === null
          ? Prisma.DbNull
          : (patch.viewport as unknown as Prisma.InputJsonValue);
    }

    const doc = await tx.canvasDocument.update({
      where: { id: existing.id },
      data,
      select: DOCUMENT_SELECT,
    });

    if (patch.title !== undefined && patch.title !== existing.title) {
      await tx.activityLog.create({
        data: {
          workspaceId,
          actorId,
          action: 'DOCUMENT_EDITED',
          entityType: 'document',
          entityId: doc.id,
          summary: `Renamed board "${existing.title}" to "${patch.title}"`,
        },
      });
    }

    return doc;
  }, TX_OPTIONS);

  return toCanvasDocumentDTO(updated);
}

/**
 * Transactionally applies a batch of CanvasOps to a board with:
 * - Retry safety via bounded LRU `clientBatchId` replay cache + idempotent `CREATE` UUIDs
 * - `FOR UPDATE` row lock on `canvas_documents` for monotonic document revisions
 * - Per-object optimistic `version` checks (rejected objects remain untouched; valid siblings commit)
 * - Document revision bump ONLY when at least one mutation is actually accepted
 * - Strict `type <-> props` validation and `workspaceId <-> documentId` IDOR scoping
 */
export async function applyCanvasOpsBatch(
  workspaceId: string,
  docId: string,
  actorId: string,
  isArchived: boolean,
  batch: ApplyCanvasOpsRequestDTO,
): Promise<ApplyCanvasOpsResponseDTO> {
  assertWorkspaceNotArchived({ isArchived });

  const cacheKey = buildBatchCacheKey(docId, actorId, batch.clientBatchId);
  const cached = batchIdempotencyCache.get(cacheKey);
  if (cached) {
    return { ...cached, replayed: true };
  }

  const db = getPrismaClient();
  const response = await db.$transaction(async (tx) => {
    // Lock the parent document row so concurrent batches serialize revision assignment cleanly.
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

    const storage = getAssetStorage();
    const existingIdsToInspect = Array.from(
      new Set(
        batch.ops
          .filter((op): op is Extract<typeof op, { kind: 'UPDATE' | 'RESTORE' }> =>
            op.kind === 'UPDATE' || op.kind === 'RESTORE',
          )
          .map((op) => op.objectId),
      ),
    );

    // Fetch existing types in JS (never filtering `type: 'IMAGE'` in SQL) so non-IMAGE ops
    // with forged `patch.props.assetId` never query `public.workspace_assets`.
    const existingMetaById = new Map<string, { type: CanvasObjectType; propsJson: unknown }>();
    if (existingIdsToInspect.length > 0) {
      const existingRows = await tx.canvasObject.findMany({
        where: {
          id: { in: existingIdsToInspect },
          documentId: docId,
        },
        select: { id: true, type: true, propsJson: true },
      });
      for (const row of existingRows) {
        existingMetaById.set(row.id, {
          type: row.type as CanvasObjectType,
          propsJson: row.propsJson,
        });
      }
    }

    // Collect candidate IMAGE assetIds ONLY after validating target object type + strict props
    // AND only when image storage is configured (avoids querying absent table pre-migration).
    const candidateAssetIds = new Set<string>();
    if (storage !== null) {
      for (const op of batch.ops) {
        if (op.kind === 'CREATE') {
          if (
            op.object.type === 'IMAGE' &&
            op.object.documentId === docId &&
            validateCanvasObjectPropsByType('IMAGE', op.object.props).success
          ) {
            candidateAssetIds.add((op.object.props as ImageProps).assetId);
          }
          continue;
        }

        if (op.kind === 'UPDATE') {
          const meta = existingMetaById.get(op.objectId);
          if (!meta || meta.type !== 'IMAGE') continue;
          if (op.patch.props !== undefined) {
            if (validateCanvasObjectPropsByType('IMAGE', op.patch.props).success) {
              candidateAssetIds.add((op.patch.props as ImageProps).assetId);
            }
          } else {
            const currentAssetId = (meta.propsJson as Partial<ImageProps> | null)?.assetId;
            if (typeof currentAssetId === 'string') {
              candidateAssetIds.add(currentAssetId);
            }
          }
          continue;
        }

        if (op.kind === 'RESTORE') {
          const meta = existingMetaById.get(op.objectId);
          if (!meta || meta.type !== 'IMAGE') continue;
          const currentAssetId = (meta.propsJson as Partial<ImageProps> | null)?.assetId;
          if (typeof currentAssetId === 'string') {
            candidateAssetIds.add(currentAssetId);
          }
        }
      }
    }

    // Lock strictly after `canvas_documents` and in ascending UUID order (deadlock-free DAG).
    const sortedAssetIds = Array.from(candidateAssetIds).sort();
    const verifiedAssetIds = new Set<string>();
    if (storage !== null && sortedAssetIds.length > 0) {
      const lockedAssets = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id"
        FROM "public"."workspace_assets"
        WHERE "id" = ANY(${sortedAssetIds}::uuid[])
          AND "workspace_id" = ${workspaceId}::uuid
        ORDER BY "id" ASC
        FOR SHARE
      `;
      for (const row of lockedAssets) {
        verifiedAssetIds.add(row.id);
      }
    }

    const appliedObjects: CanvasObjectDTO[] = [];
    const rejected: CanvasOpRejectionDTO[] = [];
    const counts: BatchMutationCounts = { created: 0, updated: 0, deleted: 0, restored: 0 };

    const getAcceptedCount = () =>
      counts.created + counts.updated + counts.deleted + counts.restored;
    const nextRevision = doc.revision + 1;

    for (const op of batch.ops) {
      if (op.kind === 'CREATE') {
        if (op.object.documentId !== docId) {
          rejected.push({
            objectId: op.object.id,
            reason: 'DOCUMENT_MISMATCH',
            message: 'Object documentId does not match the target board.',
          });
          continue;
        }

        const propsCheck = validateCanvasObjectPropsByType(op.object.type, op.object.props);
        if (!propsCheck.success) {
          rejected.push({
            objectId: op.object.id,
            reason: 'TYPE_MISMATCH',
            message: `Invalid properties for ${op.object.type}.`,
          });
          continue;
        }

        const existing = await tx.canvasObject.findUnique({
          where: { id: op.object.id },
          select: OBJECT_SELECT,
        });

        if (existing) {
          if (existing.documentId !== docId) {
            rejected.push({
              objectId: op.object.id,
              reason: 'ID_CONFLICT',
              message: 'Object ID is already in use.',
            });
          } else {
            // Retry-safe idempotent CREATE replay within the same document.
            appliedObjects.push(toCanvasObjectDTO(existing));
          }
          continue;
        }

        if (op.object.type === 'IMAGE') {
          if (storage === null) {
            rejected.push({
              objectId: op.object.id,
              reason: 'INVALID_OP',
              message: 'Image storage is not configured on this server.',
            });
            continue;
          }
          if (!verifiedAssetIds.has((op.object.props as ImageProps).assetId)) {
            rejected.push({
              objectId: op.object.id,
              reason: 'ASSET_NOT_FOUND',
              message: 'Image asset not found in this workspace.',
            });
            continue;
          }
        }

        const created = await tx.canvasObject.create({
          data: {
            id: op.object.id,
            documentId: docId,
            type: op.object.type,
            x: op.object.x,
            y: op.object.y,
            width: op.object.width,
            height: op.object.height,
            rotation: op.object.rotation,
            zIndex: op.object.zIndex,
            propsJson: op.object.props as unknown as Prisma.InputJsonValue,
            version: 1,
            revision: nextRevision,
            createdById: actorId,
            updatedById: actorId,
            deletedAt: op.object.deletedAt ? new Date(op.object.deletedAt) : null,
          },
          select: OBJECT_SELECT,
        });

        counts.created += 1;
        appliedObjects.push(toCanvasObjectDTO(created));
        continue;
      }

      if (op.kind === 'UPDATE') {
        const existing = await tx.canvasObject.findFirst({
          where: { id: op.objectId, documentId: docId },
          select: OBJECT_SELECT,
        });

        if (!existing) {
          rejected.push({
            objectId: op.objectId,
            reason: 'NOT_FOUND',
            message: 'Canvas object not found in this board.',
          });
          continue;
        }

        if (existing.version !== op.baseVersion) {
          rejected.push({
            objectId: op.objectId,
            reason: 'VERSION_CONFLICT',
            message: 'Object was modified by a newer update.',
            serverObject: toCanvasObjectDTO(existing),
          });
          continue;
        }

        if (op.patch.props !== undefined) {
          const propsCheck = validateCanvasObjectPropsByType(
            existing.type as CanvasObjectType,
            op.patch.props,
          );
          if (!propsCheck.success) {
            rejected.push({
              objectId: op.objectId,
              reason: 'TYPE_MISMATCH',
              message: `Properties do not match object type ${existing.type}.`,
              serverObject: toCanvasObjectDTO(existing),
            });
            continue;
          }
        }

        if (existing.type === 'IMAGE') {
          if (storage === null) {
            rejected.push({
              objectId: op.objectId,
              reason: 'INVALID_OP',
              message: 'Image storage is not configured on this server.',
              serverObject: toCanvasObjectDTO(existing),
            });
            continue;
          }
          const resultingAssetId =
            op.patch.props !== undefined
              ? (op.patch.props as Partial<ImageProps>).assetId
              : (existing.propsJson as Partial<ImageProps> | null)?.assetId;
          if (typeof resultingAssetId !== 'string' || !verifiedAssetIds.has(resultingAssetId)) {
            rejected.push({
              objectId: op.objectId,
              reason: 'ASSET_NOT_FOUND',
              message: 'Image asset not found in this workspace.',
              serverObject: toCanvasObjectDTO(existing),
            });
            continue;
          }
        }

        const updateData: Prisma.CanvasObjectUncheckedUpdateManyInput = {};
        let hasPatchField = false;
        if (op.patch.x !== undefined) {
          updateData.x = op.patch.x;
          hasPatchField = true;
        }
        if (op.patch.y !== undefined) {
          updateData.y = op.patch.y;
          hasPatchField = true;
        }
        if (op.patch.width !== undefined) {
          updateData.width = op.patch.width;
          hasPatchField = true;
        }
        if (op.patch.height !== undefined) {
          updateData.height = op.patch.height;
          hasPatchField = true;
        }
        if (op.patch.rotation !== undefined) {
          updateData.rotation = op.patch.rotation;
          hasPatchField = true;
        }
        if (op.patch.zIndex !== undefined) {
          updateData.zIndex = op.patch.zIndex;
          hasPatchField = true;
        }
        if (op.patch.props !== undefined) {
          updateData.propsJson = op.patch.props as unknown as Prisma.InputJsonValue;
          hasPatchField = true;
        }

        if (!hasPatchField) {
          appliedObjects.push(toCanvasObjectDTO(existing));
          continue;
        }

        updateData.version = { increment: 1 };
        updateData.revision = nextRevision;
        updateData.updatedById = actorId;

        const result = await tx.canvasObject.updateMany({
          where: { id: existing.id, documentId: docId, version: op.baseVersion },
          data: updateData,
        });

        if (result.count === 0) {
          const latest = await tx.canvasObject.findFirst({
            where: { id: op.objectId, documentId: docId },
            select: OBJECT_SELECT,
          });
          rejected.push({
            objectId: op.objectId,
            reason: 'VERSION_CONFLICT',
            message: 'Object was modified by a newer update.',
            ...(latest ? { serverObject: toCanvasObjectDTO(latest) } : {}),
          });
          continue;
        }

        const updated = await tx.canvasObject.findUniqueOrThrow({
          where: { id: existing.id },
          select: OBJECT_SELECT,
        });
        counts.updated += 1;
        appliedObjects.push(toCanvasObjectDTO(updated));
        continue;
      }

      if (op.kind === 'DELETE' || op.kind === 'RESTORE') {
        const existing = await tx.canvasObject.findFirst({
          where: { id: op.objectId, documentId: docId },
          select: OBJECT_SELECT,
        });

        if (!existing) {
          rejected.push({
            objectId: op.objectId,
            reason: 'NOT_FOUND',
            message: 'Canvas object not found in this board.',
          });
          continue;
        }

        if (existing.version !== op.baseVersion) {
          rejected.push({
            objectId: op.objectId,
            reason: 'VERSION_CONFLICT',
            message: 'Object was modified by a newer update.',
            serverObject: toCanvasObjectDTO(existing),
          });
          continue;
        }

        const isAlreadyTargetState =
          op.kind === 'DELETE' ? existing.deletedAt !== null : existing.deletedAt === null;
        if (isAlreadyTargetState) {
          appliedObjects.push(toCanvasObjectDTO(existing));
          continue;
        }

        if (op.kind === 'RESTORE' && existing.type === 'IMAGE') {
          if (storage === null) {
            rejected.push({
              objectId: op.objectId,
              reason: 'INVALID_OP',
              message: 'Image storage is not configured on this server.',
              serverObject: toCanvasObjectDTO(existing),
            });
            continue;
          }
          const assetId = (existing.propsJson as Partial<ImageProps> | null)?.assetId;
          if (typeof assetId !== 'string' || !verifiedAssetIds.has(assetId)) {
            rejected.push({
              objectId: op.objectId,
              reason: 'ASSET_NOT_FOUND',
              message: 'Image asset not found in this workspace.',
              serverObject: toCanvasObjectDTO(existing),
            });
            continue;
          }
        }

        const result = await tx.canvasObject.updateMany({
          where: { id: existing.id, documentId: docId, version: op.baseVersion },
          data: {
            deletedAt: op.kind === 'DELETE' ? new Date() : null,
            version: { increment: 1 },
            revision: nextRevision,
            updatedById: actorId,
          },
        });

        if (result.count === 0) {
          const latest = await tx.canvasObject.findFirst({
            where: { id: op.objectId, documentId: docId },
            select: OBJECT_SELECT,
          });
          rejected.push({
            objectId: op.objectId,
            reason: 'VERSION_CONFLICT',
            message: 'Object was modified by a newer update.',
            ...(latest ? { serverObject: toCanvasObjectDTO(latest) } : {}),
          });
          continue;
        }

        const updated = await tx.canvasObject.findUniqueOrThrow({
          where: { id: existing.id },
          select: OBJECT_SELECT,
        });
        if (op.kind === 'DELETE') counts.deleted += 1;
        else counts.restored += 1;
        appliedObjects.push(toCanvasObjectDTO(updated));
      }
    }

    let finalRevision = doc.revision;
    if (getAcceptedCount() > 0) {
      finalRevision = nextRevision;
      await tx.$executeRaw`
        UPDATE "public"."canvas_documents"
        SET "revision" = ${finalRevision}, "updated_at" = NOW()
        WHERE "id" = ${docId}::uuid
      `;

      const activity = buildBatchActivityMeta(counts, doc.title);
      await tx.activityLog.create({
        data: {
          workspaceId,
          actorId,
          action: activity.action,
          entityType: 'document',
          entityId: docId,
          summary: activity.summary,
          metadataJson: {
            clientBatchId: batch.clientBatchId,
            revision: finalRevision,
            counts,
          } as unknown as Prisma.InputJsonValue,
        },
      });

      // Automatic checkpoint strictly every 25 accepted revisions (zero board_versions SQL on 24/25 batches).
      if (finalRevision > 0 && finalRevision % VERSION_LIMITS.AUTO_INTERVAL_REVISIONS === 0) {
        await createAutoCheckpointInTx(tx, {
          documentId: docId,
          actorId,
          revision: finalRevision,
          gridEnabled: doc.grid_enabled,
        });
      }
    }

    return {
      clientBatchId: batch.clientBatchId,
      documentRevision: finalRevision,
      appliedObjects,
      rejected,
      replayed: false,
    };
  }, TX_OPTIONS);

  batchIdempotencyCache.set(cacheKey, response);
  return response;
}
