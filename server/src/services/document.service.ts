import {
  SYNC_LIMITS,
  VERSION_LIMITS,
  areNormalizedCreateIntentsEqual,
  getUtf8ByteLength,
  hasWorkspacePermission,
  isCompactReceipt,
  serializeReceiptWithBound,
  validateCanvasObjectPropsByType,
  type ApplyCanvasOpsRequestDTO,
  type ApplyCanvasOpsResponseDTO,
  type CanvasDocumentDTO,
  type CanvasObjectDTO,
  type CanvasObjectProps,
  type CanvasObjectType,
  type CanvasOpRejectionDTO,
  type CanvasOpsAppliedPayload,
  type CanvasViewport,
  type CompactCanvasOpReceiptDTO,
  type DocumentSnapshotDTO,
  type ImageProps,
  type StoredCanvasOpReceiptDTO,
  type WorkspaceRole,
  type WorkspaceVisibility,
} from '@synclayer/shared';
import { Prisma } from '../generated/prisma/client.js';
import { getPrismaClient } from '../config/db.js';
import { assertWorkspaceNotArchived } from '../middleware/workspaceAuth.js';
import {
  broadcastCanvasOpsApplied,
  broadcastCanvasSyncRequired,
} from '../socket/realtimeBus.js';
import { getAssetStorage } from '../storage/assetStorage.js';
import { AppError } from '../utils/AppError.js';
import {
  buildBatchActivityMeta,
  sha256CanonicalBatchOps,
  toCanvasDocumentDTO,
  toCanvasObjectDTO,
  type BatchMutationCounts,
} from '../utils/canvasOps.js';
import {
  classifyCanvasOpsErrorCode,
  emitBroadcastFailed,
  emitCanvasOpsCompleted,
  emitReceiptCleanup,
} from '../utils/syncTelemetry.js';
import { createAutoCheckpointInTx } from './version.service.js';

const TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 } as const;
const BATCH_TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 } as const;
const RECEIPT_CLEANUP_COOLDOWN_MS = 5 * 60 * 1000;

let lastReceiptCleanupAt = 0;
let receiptCleanupInFlight = false;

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

interface SnapshotJoinRow {
  ws_id: string;
  ws_name: string;
  ws_visibility: WorkspaceVisibility;
  ws_is_archived: boolean;
  ws_my_role: WorkspaceRole | null;
  doc_id: string | null;
  doc_title: string | null;
  doc_grid_enabled: boolean | null;
  doc_viewport_json: unknown;
  doc_revision: number | null;
  doc_updated_at: Date | null;
  obj_id: string | null;
  obj_document_id: string | null;
  obj_type: CanvasObjectType | null;
  obj_x: number | null;
  obj_y: number | null;
  obj_width: number | null;
  obj_height: number | null;
  obj_rotation: number | null;
  obj_z_index: number | null;
  obj_props_json: unknown;
  obj_version: number | null;
  obj_revision: number | null;
  obj_created_by_id: string | null;
  obj_updated_by_id: string | null;
  obj_deleted_at: Date | null;
  obj_created_at: Date | null;
  obj_updated_at: Date | null;
}

export interface ApplyCanvasOpsOptions {
  source?: 'socket' | 'rest';
  excludeSocketId?: string;
}

/**
 * Single-SQL CTE + LEFT JOIN snapshot/delta query (H1, L2, D4.3, D4.4):
 * Reads workspace, membership role, document revision/metadata, and objects from ONE
 * PostgreSQL MVCC snapshot in a single round-trip with zero writer blocking.
 */
export async function getDocumentSnapshot(
  workspaceId: string,
  docId: string,
  viewerUserId: string | null,
  sinceRevision?: number,
): Promise<DocumentSnapshotDTO> {
  const db = getPrismaClient();
  const isDelta = sinceRevision !== undefined;

  const memberJoinCondition = viewerUserId
    ? Prisma.sql`wm."workspace_id" = w."id" AND wm."user_id" = ${viewerUserId}::uuid`
    : Prisma.sql`FALSE`;

  const objectFilterCondition = isDelta
    ? Prisma.sql`co."revision" > ${sinceRevision}::int`
    : Prisma.sql`co."deleted_at" IS NULL`;

  const orderByClause = isDelta
    ? Prisma.sql`co."revision" ASC NULLS LAST, co."z_index" ASC NULLS LAST, co."created_at" ASC NULLS LAST, co."id" ASC NULLS LAST`
    : Prisma.sql`co."z_index" ASC NULLS LAST, co."created_at" ASC NULLS LAST, co."id" ASC NULLS LAST`;

  const rows = await db.$queryRaw<SnapshotJoinRow[]>(Prisma.sql`
    WITH ws AS (
      SELECT w."id", w."name", w."visibility", w."is_archived", wm."role" AS "my_role"
      FROM "public"."workspaces" w
      LEFT JOIN "public"."workspace_members" wm
        ON ${memberJoinCondition}
      WHERE w."id" = ${workspaceId}::uuid
    ),
    doc AS (
      SELECT d."id", d."workspace_id", d."title", d."grid_enabled",
             d."viewport_json", d."revision", d."updated_at"
      FROM "public"."canvas_documents" d
      WHERE d."id" = ${docId}::uuid AND d."workspace_id" = ${workspaceId}::uuid
    )
    SELECT
      ws."id" AS "ws_id", ws."name" AS "ws_name", ws."visibility" AS "ws_visibility",
      ws."is_archived" AS "ws_is_archived", ws."my_role" AS "ws_my_role",
      doc."id" AS "doc_id", doc."title" AS "doc_title", doc."grid_enabled" AS "doc_grid_enabled",
      doc."viewport_json" AS "doc_viewport_json", doc."revision" AS "doc_revision", doc."updated_at" AS "doc_updated_at",
      co."id" AS "obj_id", co."document_id" AS "obj_document_id", co."type" AS "obj_type",
      co."x" AS "obj_x", co."y" AS "obj_y", co."width" AS "obj_width", co."height" AS "obj_height",
      co."rotation" AS "obj_rotation", co."z_index" AS "obj_z_index", co."props_json" AS "obj_props_json",
      co."version" AS "obj_version", co."revision" AS "obj_revision",
      co."created_by_id" AS "obj_created_by_id", co."updated_by_id" AS "obj_updated_by_id",
      co."deleted_at" AS "obj_deleted_at", co."created_at" AS "obj_created_at", co."updated_at" AS "obj_updated_at"
    FROM ws
    LEFT JOIN doc ON doc."workspace_id" = ws."id"
    LEFT JOIN "public"."canvas_objects" co
      ON co."document_id" = doc."id" AND (${objectFilterCondition})
    ORDER BY ${orderByClause}
  `);

  const first = rows[0];
  if (!first) {
    throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
  }

  // Re-verify authorization strictly from the MVCC snapshot row (closes TOCTOU races).
  if (!first.ws_my_role && (first.ws_is_archived || first.ws_visibility !== 'PUBLIC')) {
    throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
  }
  if (!hasWorkspacePermission(first.ws_my_role, 'canvas:read', first.ws_visibility)) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'You do not have permission to perform this action on this workspace.',
    );
  }
  if (!first.doc_id || first.doc_title === null || first.doc_grid_enabled === null || first.doc_revision === null || !first.doc_updated_at) {
    throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Canvas document not found.');
  }

  const objects: CanvasObjectDTO[] = [];
  for (const row of rows) {
    if (!row.obj_id) continue;
    objects.push({
      id: row.obj_id,
      documentId: row.obj_document_id!,
      type: row.obj_type!,
      x: row.obj_x!,
      y: row.obj_y!,
      width: row.obj_width!,
      height: row.obj_height!,
      rotation: row.obj_rotation!,
      zIndex: row.obj_z_index!,
      props: row.obj_props_json as CanvasObjectProps,
      version: row.obj_version!,
      revision: row.obj_revision!,
      createdById: row.obj_created_by_id,
      updatedById: row.obj_updated_by_id,
      deletedAt: row.obj_deleted_at ? row.obj_deleted_at.toISOString() : null,
      ...(row.obj_created_at ? { createdAt: row.obj_created_at.toISOString() } : {}),
      updatedAt: row.obj_updated_at!.toISOString(),
    });
  }

  const canWrite =
    !first.ws_is_archived &&
    hasWorkspacePermission(first.ws_my_role, 'canvas:write', first.ws_visibility);

  return {
    document: toCanvasDocumentDTO({
      id: first.doc_id,
      workspaceId: first.ws_id,
      title: first.doc_title,
      gridEnabled: first.doc_grid_enabled,
      viewportJson: first.doc_viewport_json,
      revision: first.doc_revision,
      updatedAt: first.doc_updated_at,
    }),
    objects,
    isDelta,
    sinceRevision: isDelta ? sinceRevision : null,
    workspace: {
      id: first.ws_id,
      name: first.ws_name,
      visibility: first.ws_visibility,
      isArchived: first.ws_is_archived,
      myRole: first.ws_my_role,
      canWrite,
    },
  };
}

/**
 * Updates board metadata (`title`, `gridEnabled`, `viewport`) without incrementing `revision`.
 * Acquires locks in strict sequential DAG order: `workspaces FOR SHARE` -> `canvas_documents FOR UPDATE`.
 */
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

    const lockedDocs = await tx.$queryRaw<Array<{ id: string; title: string }>>`
      SELECT "id", "title"
      FROM "public"."canvas_documents"
      WHERE "id" = ${docId}::uuid AND "workspace_id" = ${workspaceId}::uuid
      FOR UPDATE
    `;
    const existing = lockedDocs[0];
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
 * Re-hydrates a compacted (>600 KB) receipt replay from current canonical rows in the same locked tx.
 * Flags `receiptHydratedFromCurrent: true` so callers know DTOs reflect live state.
 */
async function hydrateCompactReceipt(
  tx: Prisma.TransactionClient,
  docId: string,
  compact: CompactCanvasOpReceiptDTO,
): Promise<ApplyCanvasOpsResponseDTO> {
  const rejectNeedsServerObj = new Set([
    'VERSION_CONFLICT',
    'TYPE_MISMATCH',
    'INVALID_OP',
    'ASSET_NOT_FOUND',
    'ID_CONFLICT',
  ]);
  const idsToFetch = Array.from(
    new Set([
      ...compact.appliedObjectIds,
      ...compact.rejected
        .filter((r) => rejectNeedsServerObj.has(r.reason))
        .map((r) => r.objectId),
    ]),
  );

  const byId = new Map<string, CanvasObjectDTO>();
  if (idsToFetch.length > 0) {
    const rows = await tx.canvasObject.findMany({
      where: { id: { in: idsToFetch }, documentId: docId },
      select: OBJECT_SELECT,
    });
    for (const row of rows) {
      byId.set(row.id, toCanvasObjectDTO(row));
    }
  }

  return {
    clientBatchId: compact.clientBatchId,
    documentRevision: compact.documentRevision,
    appliedObjects: compact.appliedObjectIds
      .map((id) => byId.get(id))
      .filter((o): o is CanvasObjectDTO => Boolean(o)),
    rejected: compact.rejected.map((r) => {
      const serverObject = rejectNeedsServerObj.has(r.reason) ? byId.get(r.objectId) : undefined;
      return {
        objectId: r.objectId,
        reason: r.reason,
        message: r.message,
        ...(serverObject ? { serverObject } : {}),
      };
    }),
    replayed: true,
    receiptHydratedFromCurrent: true,
  };
}

/**
 * Bounded, deadlock-free expired receipt cleanup running strictly OUTSIDE the mutation tx.
 * Never locks `workspaces`, `canvas_documents`, or `workspace_assets`.
 */
export async function runBoundedExpiredReceiptCleanup(): Promise<number> {
  const startedAt = Date.now();
  try {
    const db = getPrismaClient();
    const deleted = await db.$executeRaw`
      DELETE FROM "public"."canvas_op_batches"
      WHERE ("document_id", "actor_id", "client_batch_id") IN (
        SELECT "document_id", "actor_id", "client_batch_id"
        FROM "public"."canvas_op_batches"
        WHERE "expires_at" <= (NOW() AT TIME ZONE 'UTC')
        ORDER BY "expires_at" ASC
        LIMIT 50
        FOR UPDATE SKIP LOCKED
      )
    `;
    const deletedCount = Number(deleted);
    emitReceiptCleanup({
      deletedCount,
      durationMs: Date.now() - startedAt,
      outcome: 'ok',
    });
    return deletedCount;
  } catch (err) {
    emitReceiptCleanup({
      deletedCount: 0,
      durationMs: Date.now() - startedAt,
      outcome: 'error',
    });
    throw err;
  }
}

function scheduleReceiptCleanupIfDue(): void {
  const now = Date.now();
  if (receiptCleanupInFlight || now - lastReceiptCleanupAt < RECEIPT_CLEANUP_COOLDOWN_MS) {
    return;
  }
  lastReceiptCleanupAt = now;
  receiptCleanupInFlight = true;
  void runBoundedExpiredReceiptCleanup()
    .catch(() => {
      // Failure is already reported via aggregate `sync.receipt.cleanup` telemetry.
    })
    .finally(() => {
      receiptCleanupInFlight = false;
    });
}

export function resetReceiptCleanupCooldown(): void {
  lastReceiptCleanupAt = 0;
  receiptCleanupInFlight = false;
}

function emitPostCommitBroadcast(
  docId: string,
  actorId: string,
  clientBatchId: string,
  revision: number,
  committedObjects: CanvasObjectDTO[],
  options?: ApplyCanvasOpsOptions,
): void {
  let currentEvent: 'ops_applied' | 'sync_required' = 'ops_applied';
  try {
    const payload: CanvasOpsAppliedPayload = {
      documentId: docId,
      revision,
      actorId,
      clientBatchId,
      source: options?.source ?? 'rest',
      appliedObjects: committedObjects,
    };
    const byteLength = getUtf8ByteLength(JSON.stringify(payload));
    if (byteLength <= SYNC_LIMITS.MAX_OPS_PAYLOAD_BYTES) {
      broadcastCanvasOpsApplied(payload, options?.excludeSocketId);
    } else {
      emitBroadcastFailed({ event: 'ops_applied', reason: 'oversized' });
      currentEvent = 'sync_required';
      broadcastCanvasSyncRequired({
        documentId: docId,
        serverRevision: revision,
        reason: 'BATCH_TOO_LARGE',
      });
    }
  } catch {
    // Post-commit best-effort broadcast MUST never fail an already-committed DB ack.
    emitBroadcastFailed({ event: currentEvent, reason: 'emit_error' });
  }
}

/**
 * Transactionally applies a batch of CanvasOps as the SINGLE authoritative persistence path
 * shared by REST `/ops` and Socket.IO `canvas:ops`:
 * - Strict sequential DAG locking: `workspaces FOR SHARE` -> `canvas_documents FOR UPDATE` -> `workspace_assets FOR SHARE` (sorted UUID)
 * - Durable 24h `canvas_op_batches` receipts with recursive canonical SHA-256 `request_hash` (excludes `baseRevision`)
 * - Authoritative `expires_at` check: expired rows are NEVER replayed; deleted atomically before strict Section 5.3 processing
 * - Enforced `MAX_RECEIPT_RESPONSE_BYTES` (600 KB) compact receipt fallback with replay hydration
 * - Strict normalized `CREATE` UUID replay equivalence (D1) — zero silent masking of mismatched creates
 * - Best-effort post-commit broadcast strictly of committed accepted DTOs (never rejected ops or replays)
 */
export async function applyCanvasOpsBatch(
  workspaceId: string,
  docId: string,
  actorId: string,
  isArchived: boolean,
  batch: ApplyCanvasOpsRequestDTO,
  options?: ApplyCanvasOpsOptions,
): Promise<ApplyCanvasOpsResponseDTO> {
  const startedAt = Date.now();
  const transport = options?.source ?? 'rest';
  const opCount = batch.ops.length;

  let txResult: {
    response: ApplyCanvasOpsResponseDTO;
    committedObjects: CanvasObjectDTO[];
    acceptedCount: number;
    replayed: boolean;
    isCompact: boolean;
  };
  try {
    assertWorkspaceNotArchived({ isArchived });

    const requestHash = sha256CanonicalBatchOps(batch.ops);
    const db = getPrismaClient();

    txResult = await db.$transaction(async (tx) => {
    // Level 1: Lock parent workspace FOR SHARE (serializes against archive FOR NO KEY UPDATE & delete FOR UPDATE).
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

    // Level 2: Lock parent document row FOR UPDATE for monotonic revision assignment.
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

    // Durable idempotency receipt lookup inside document lock.
    const receipts = await tx.$queryRaw<
      Array<{
        request_hash: string;
        response_json: StoredCanvasOpReceiptDTO;
        is_expired: boolean;
      }>
    >`
      SELECT "request_hash",
             "response_json",
             ("expires_at" <= (NOW() AT TIME ZONE 'UTC')) AS "is_expired"
      FROM "public"."canvas_op_batches"
      WHERE "document_id" = ${docId}::uuid
        AND "actor_id" = ${actorId}::uuid
        AND "client_batch_id" = ${batch.clientBatchId}::uuid
    `;
    const receipt = receipts[0];
    if (receipt) {
      if (!receipt.is_expired) {
        if (receipt.request_hash !== requestHash) {
          throw new AppError(
            409,
            'IDEMPOTENCY_KEY_REUSED',
            'This clientBatchId was already used with a different operation payload.',
          );
        }
        const compactReceipt = isCompactReceipt(receipt.response_json);
        const replayResponse: ApplyCanvasOpsResponseDTO = compactReceipt
          ? await hydrateCompactReceipt(tx, docId, receipt.response_json as CompactCanvasOpReceiptDTO)
          : { ...(receipt.response_json as ApplyCanvasOpsResponseDTO), replayed: true };
        return {
          response: replayResponse,
          committedObjects: [] as CanvasObjectDTO[],
          acceptedCount: 0,
          replayed: true,
          isCompact: compactReceipt,
        };
      }

      // Authoritative expiry: NEVER replay an expired receipt even if cleanup hasn't deleted it yet.
      // Safe against concurrent SKIP LOCKED cleanup (either cleanup skipped our locked row or already removed it).
      await tx.$executeRaw`
        DELETE FROM "public"."canvas_op_batches"
        WHERE "document_id" = ${docId}::uuid
          AND "actor_id" = ${actorId}::uuid
          AND "client_batch_id" = ${batch.clientBatchId}::uuid
          AND "expires_at" <= (NOW() AT TIME ZONE 'UTC')
      `;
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

    // Level 3: Lock strictly after `canvas_documents` and in ascending UUID order (deadlock-free DAG).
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
    const committedObjects: CanvasObjectDTO[] = [];
    const rejected: CanvasOpRejectionDTO[] = [];
    const counts: BatchMutationCounts = { created: 0, updated: 0, deleted: 0, restored: 0 };

    const getAcceptedCount = () =>
      counts.created + counts.updated + counts.deleted + counts.restored;
    const nextRevision = doc.revision + 1;

    // Track last op index touching each ID so independent CREATEs can be bulk-inserted
    // in 2 RTTs (findMany + createManyAndReturn) instead of 2*N RTTs over remote PostgreSQL.
    const lastOpIndexById = new Map<string, number>();
    const createIdsToPrefetch = new Set<string>();
    for (let i = 0; i < batch.ops.length; i += 1) {
      const op = batch.ops[i]!;
      if (op.kind === 'CREATE') {
        lastOpIndexById.set(op.object.id, i);
        if (
          op.object.documentId === docId &&
          validateCanvasObjectPropsByType(op.object.type, op.object.props).success
        ) {
          createIdsToPrefetch.add(op.object.id);
        }
      } else {
        lastOpIndexById.set(op.objectId, i);
      }
    }

    const existingCreateById = new Map<string, {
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
    }>();
    if (createIdsToPrefetch.size > 0) {
      const prefetched = await tx.canvasObject.findMany({
        where: { id: { in: Array.from(createIdsToPrefetch) } },
        select: OBJECT_SELECT,
      });
      for (const row of prefetched) {
        existingCreateById.set(row.id, {
          ...row,
          type: row.type as CanvasObjectType,
        });
      }
    }

    const batchedCreates: Array<{
      data: Prisma.CanvasObjectCreateManyInput;
      dto: CanvasObjectDTO;
      appliedIdx: number;
      committedIdx: number;
    }> = [];
    const batchNow = new Date();

    for (let opIdx = 0; opIdx < batch.ops.length; opIdx += 1) {
      const op = batch.ops[opIdx]!;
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

        const existing = existingCreateById.get(op.object.id) ?? null;

        if (existing) {
          if (existing.documentId !== docId) {
            // Never attach serverObject across document boundaries (prevents IDOR leak).
            rejected.push({
              objectId: op.object.id,
              reason: 'ID_CONFLICT',
              message: 'Object ID is already in use.',
            });
          } else {
            const existingDTO = toCanvasObjectDTO(existing);
            if (areNormalizedCreateIntentsEqual(op, existingDTO, docId, actorId)) {
              // Proven exact normalized duplicate-free CREATE replay (D1).
              appliedObjects.push(existingDTO);
            } else {
              rejected.push({
                objectId: op.object.id,
                reason: 'ID_CONFLICT',
                message: 'Object ID conflicts with an existing object on this board.',
                serverObject: existingDTO,
              });
            }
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

        const createData: Prisma.CanvasObjectCreateManyInput = {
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
          createdAt: batchNow,
          updatedAt: batchNow,
        };

        // Defer independent CREATEs to a single bulk INSERT (without RETURNING payload download)
        // so 85-100 object batches complete fast and safely inside TX_OPTIONS.timeout on remote PG.
        if (lastOpIndexById.get(op.object.id) === opIdx) {
          const appliedIdx = appliedObjects.length;
          const committedIdx = committedObjects.length;
          const dto: CanvasObjectDTO = {
            id: op.object.id,
            documentId: docId,
            type: op.object.type,
            x: op.object.x,
            y: op.object.y,
            width: op.object.width,
            height: op.object.height,
            rotation: op.object.rotation,
            zIndex: op.object.zIndex,
            props: op.object.props as CanvasObjectProps,
            version: 1,
            revision: nextRevision,
            createdById: actorId,
            updatedById: actorId,
            deletedAt: createData.deletedAt instanceof Date ? createData.deletedAt.toISOString() : null,
            createdAt: batchNow.toISOString(),
            updatedAt: batchNow.toISOString(),
          };
          appliedObjects.push(null as unknown as CanvasObjectDTO);
          committedObjects.push(null as unknown as CanvasObjectDTO);
          batchedCreates.push({ data: createData, dto, appliedIdx, committedIdx });
          counts.created += 1;
          continue;
        }

        const created = await tx.canvasObject.create({
          data: createData,
          select: OBJECT_SELECT,
        });

        existingCreateById.set(created.id, {
          ...created,
          type: created.type as CanvasObjectType,
        });
        const dto = toCanvasObjectDTO(created);
        counts.created += 1;
        appliedObjects.push(dto);
        committedObjects.push(dto);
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
        const dto = toCanvasObjectDTO(updated);
        counts.updated += 1;
        appliedObjects.push(dto);
        committedObjects.push(dto);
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
        const dto = toCanvasObjectDTO(updated);
        if (op.kind === 'DELETE') counts.deleted += 1;
        else counts.restored += 1;
        appliedObjects.push(dto);
        committedObjects.push(dto);
      }
    }

    // Flush deferred independent CREATEs in a single RTT before revision update / auto-checkpoint.
    if (batchedCreates.length === 1) {
      const item = batchedCreates[0]!;
      const created = await tx.canvasObject.create({
        data: item.data,
        select: OBJECT_SELECT,
      });
      const dto = toCanvasObjectDTO(created);
      appliedObjects[item.appliedIdx] = dto;
      committedObjects[item.committedIdx] = dto;
    } else if (batchedCreates.length > 1) {
      await tx.canvasObject.createMany({
        data: batchedCreates.map((c) => c.data),
      });
      for (const item of batchedCreates) {
        appliedObjects[item.appliedIdx] = item.dto;
        committedObjects[item.committedIdx] = item.dto;
      }
    }

    const acceptedCount = getAcceptedCount();
    let finalRevision = doc.revision;
    if (acceptedCount > 0) {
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

    const responseBody: ApplyCanvasOpsResponseDTO = {
      clientBatchId: batch.clientBatchId,
      documentRevision: finalRevision,
      appliedObjects,
      rejected,
      replayed: false,
    };

    // Enforce MAX_RECEIPT_RESPONSE_BYTES (600_000 UTF-8 bytes) and explicit UTC expires_at.
    const { json: storedJson, compact: isCompact } = serializeReceiptWithBound(
      responseBody,
      SYNC_LIMITS.MAX_RECEIPT_RESPONSE_BYTES,
    );
    await tx.$executeRaw`
      INSERT INTO "public"."canvas_op_batches"
        ("document_id", "actor_id", "client_batch_id", "request_hash", "document_revision", "accepted_count", "response_json", "expires_at")
      VALUES
        (${docId}::uuid, ${actorId}::uuid, ${batch.clientBatchId}::uuid, ${requestHash},
         ${finalRevision}, ${acceptedCount}, ${storedJson}::jsonb, (NOW() AT TIME ZONE 'UTC') + interval '24 hours')
    `;

    return {
      response: responseBody,
      committedObjects,
      acceptedCount,
      replayed: false,
      isCompact,
    };
  }, BATCH_TX_OPTIONS);
  } catch (err) {
    const isAppErr = err instanceof AppError;
    const outcome = isAppErr ? (err.statusCode === 409 ? 'conflict' : 'rejected') : 'error';
    emitCanvasOpsCompleted({
      transport,
      outcome,
      durationMs: Date.now() - startedAt,
      opCount,
      acceptedCount: 0,
      rejectedCount: 0,
      isCompact: false,
      errorCode: isAppErr ? classifyCanvasOpsErrorCode(err.code) : 'INTERNAL_ERROR',
    });
    throw err;
  }

  const rejectedCount = txResult.response.rejected.length;
  const outcome = txResult.replayed
    ? 'replayed'
    : txResult.acceptedCount > 0
      ? rejectedCount > 0
        ? 'partial'
        : 'applied'
      : rejectedCount > 0
        ? txResult.response.rejected.some(
            (r) => r.reason === 'VERSION_CONFLICT' || r.reason === 'ID_CONFLICT',
          )
          ? 'conflict'
          : 'rejected'
        : 'applied';

  emitCanvasOpsCompleted({
    transport,
    outcome,
    durationMs: Date.now() - startedAt,
    opCount,
    acceptedCount: txResult.acceptedCount,
    rejectedCount,
    isCompact: txResult.isCompact,
  });

  if (txResult.acceptedCount > 0 && !txResult.replayed) {
    emitPostCommitBroadcast(
      docId,
      actorId,
      batch.clientBatchId,
      txResult.response.documentRevision,
      txResult.committedObjects,
      options,
    );
  }
  scheduleReceiptCleanupIfDue();

  return txResult.response;
}
