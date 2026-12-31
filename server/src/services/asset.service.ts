import crypto from 'node:crypto';
import type { AllowedImageMimeType, WorkspaceAssetDTO } from '@synclayer/shared';
import { getPrismaClient } from '../config/db.js';
import { assertWorkspaceNotArchived } from '../middleware/workspaceAuth.js';
import {
  buildAssetStorageKey,
  getAssetStorage,
  type AssetGetResult,
  type AssetStorage,
} from '../storage/assetStorage.js';
import { AppError } from '../utils/AppError.js';
import { sanitizeOriginalFilename, validateImageBuffer } from '../utils/imageValidation.js';
import { logger } from '../utils/logger.js';

const TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 } as const;
const DELETE_BATCH_SIZE = 5;

function toWorkspaceAssetDTO(row: {
  id: string;
  workspaceId: string;
  mimeType: string;
  byteSize: number;
  width: number;
  height: number;
  originalName: string;
  createdAt: Date;
}): WorkspaceAssetDTO {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    mimeType: row.mimeType as AllowedImageMimeType,
    byteSize: row.byteSize,
    width: row.width,
    height: row.height,
    originalName: row.originalName,
    url: `/api/workspaces/${row.workspaceId}/assets/${row.id}`,
    createdAt: row.createdAt.toISOString(),
  };
}

export function requireConfiguredStorage(): AssetStorage {
  const storage = getAssetStorage();
  if (!storage) {
    throw new AppError(
      503,
      'STORAGE_NOT_CONFIGURED',
      'Image storage is not configured on this server.',
    );
  }
  return storage;
}

async function deleteKeyWithRetry(storage: AssetStorage, key: string): Promise<void> {
  try {
    await storage.delete(key);
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 150));
    await storage.delete(key);
  }
}

/**
 * Best-effort bounded deletion of R2 keys after DB commit.
 * Cross-system DB + R2 deletes are not atomic; failed keys are logged for reconciliation.
 */
export async function cleanupStorageKeysBestEffort(
  workspaceId: string,
  keys: readonly string[],
  storage: AssetStorage,
): Promise<{ failedKeys: string[] }> {
  if (keys.length === 0) return { failedKeys: [] };
  const failedKeys: string[] = [];

  for (let i = 0; i < keys.length; i += DELETE_BATCH_SIZE) {
    const slice = keys.slice(i, i + DELETE_BATCH_SIZE);
    const results = await Promise.allSettled(
      slice.map((key) => deleteKeyWithRetry(storage, key)),
    );
    results.forEach((result, idx) => {
      if (result.status === 'rejected') {
        failedKeys.push(slice[idx]!);
      }
    });
  }

  if (failedKeys.length > 0) {
    logger.error('ASSET_ORPHAN_CLEANUP_FAILED', {
      workspaceId,
      failedKeyCount: failedKeys.length,
      failedKeys,
    });
  }

  return { failedKeys };
}

export async function uploadWorkspaceAsset(
  workspaceId: string,
  uploadedById: string,
  isArchived: boolean,
  file: { buffer: Buffer; mimetype: string; originalname: string },
): Promise<WorkspaceAssetDTO> {
  assertWorkspaceNotArchived({ isArchived });
  const storage = requireConfiguredStorage();

  const info = validateImageBuffer(file.buffer, file.mimetype);
  const originalName = sanitizeOriginalFilename(file.originalname);
  const assetId = crypto.randomUUID();
  const storageKey = buildAssetStorageKey(workspaceId, assetId, info.mimeType);

  try {
    await storage.upload({
      key: storageKey,
      body: file.buffer,
      contentType: info.mimeType,
      cacheControl: 'private, max-age=31536000, immutable',
    });
  } catch (err) {
    logger.error('R2 upload failed', {
      workspaceId,
      assetId,
      message: err instanceof Error ? err.message : String(err),
    });
    throw new AppError(502, 'STORAGE_UPLOAD_FAILED', 'Unable to store image. Please retry.');
  }

  const db = getPrismaClient();
  try {
    const created = await db.workspaceAsset.create({
      data: {
        id: assetId,
        workspaceId,
        uploadedById,
        storageKey,
        mimeType: info.mimeType,
        byteSize: info.byteSize,
        width: info.width,
        height: info.height,
        originalName,
      },
      select: {
        id: true,
        workspaceId: true,
        mimeType: true,
        byteSize: true,
        width: true,
        height: true,
        originalName: true,
        createdAt: true,
      },
    });
    return toWorkspaceAssetDTO(created);
  } catch (err) {
    // Compensating delete so failed DB insertion does not silently leave an orphan object.
    try {
      await storage.delete(storageKey);
    } catch (cleanupErr) {
      logger.error('ASSET_ORPHAN_CLEANUP_FAILED', {
        workspaceId,
        reason: 'db_insert_rollback',
        failedKeyCount: 1,
        failedKeys: [storageKey],
        message: cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr),
      });
    }
    throw err;
  }
}

export async function getWorkspaceAssetStream(
  workspaceId: string,
  assetId: string,
): Promise<{
  asset: { mimeType: string; byteSize: number; originalName: string };
  stream: AssetGetResult;
}> {
  const storage = requireConfiguredStorage();
  const db = getPrismaClient();

  const row = await db.workspaceAsset.findFirst({
    where: { id: assetId, workspaceId },
    select: {
      storageKey: true,
      mimeType: true,
      byteSize: true,
      originalName: true,
    },
  });

  if (!row) {
    throw new AppError(404, 'ASSET_NOT_FOUND', 'Image asset not found in this workspace.');
  }

  const stream = await storage.get(row.storageKey);
  if (!stream) {
    throw new AppError(404, 'ASSET_NOT_FOUND', 'Stored image object could not be located.');
  }

  return {
    asset: {
      mimeType: row.mimeType,
      byteSize: row.byteSize,
      originalName: row.originalName,
    },
    stream,
  };
}

/**
 * Hard-deletes an unreferenced workspace asset with deadlock-free locking:
 *   1. Locks `workspace_assets` row `FOR UPDATE` (blocks concurrent `/ops` `FOR SHARE`).
 *   2. Checks ALL `canvas_objects` across the workspace (active AND soft-deleted tombstones).
 *   3. Rejects with `409 ASSET_IN_USE` if any reference exists (no `?force=true` bypass).
 *   4. Deletes DB row & commits, then deletes R2 object best-effort.
 */
export async function deleteWorkspaceAsset(
  workspaceId: string,
  assetId: string,
  isArchived: boolean,
): Promise<{ deletedId: string }> {
  assertWorkspaceNotArchived({ isArchived });
  const storage = requireConfiguredStorage();
  const db = getPrismaClient();

  const storageKey = await db.$transaction(async (tx) => {
    // Level 1: Lock parent workspace FOR SHARE and recheck archive state inside the transaction
    // before acquiring the exclusive workspace_assets lock (acyclic vs canvas_documents -> assets).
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

    const locked = await tx.$queryRaw<Array<{ id: string; storage_key: string }>>`
      SELECT "id", "storage_key"
      FROM "public"."workspace_assets"
      WHERE "id" = ${assetId}::uuid AND "workspace_id" = ${workspaceId}::uuid
      FOR UPDATE
    `;
    const row = locked[0];
    if (!row) {
      throw new AppError(404, 'ASSET_NOT_FOUND', 'Image asset not found in this workspace.');
    }

    const refs = await tx.$queryRaw<Array<{ found: number }>>`
      SELECT 1 AS "found"
      FROM "public"."canvas_objects" co
      INNER JOIN "public"."canvas_documents" cd ON cd."id" = co."document_id"
      WHERE cd."workspace_id" = ${workspaceId}::uuid
        AND co."type" = 'IMAGE'
        AND co."props_json"->>'assetId' = ${assetId}
      LIMIT 1
    `;
    if (refs.length > 0) {
      throw new AppError(
        409,
        'ASSET_IN_USE',
        'This image is referenced by one or more canvas objects (including undo/deleted history) and cannot be deleted.',
      );
    }

    await tx.workspaceAsset.delete({ where: { id: row.id } });
    return row.storage_key;
  }, TX_OPTIONS);

  await cleanupStorageKeysBestEffort(workspaceId, [storageKey], storage);
  return { deletedId: assetId };
}
