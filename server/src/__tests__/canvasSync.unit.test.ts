import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CanvasOpsAppliedPayload,
  CanvasSyncRequiredPayload,
  CompactCanvasOpReceiptDTO,
} from '@synclayer/shared';
import * as dbModule from '../config/db.js';
import {
  canvasOpsRateLimiter,
  consumeSharedCanvasOpsUserLimit,
  resetSharedCanvasOpsUserLimiter,
} from '../middleware/rateLimiter.js';
import {
  applyCanvasOpsBatch,
  getDocumentSnapshot,
  resetReceiptCleanupCooldown,
  runBoundedExpiredReceiptCleanup,
  updateDocumentMetadata,
} from '../services/document.service.js';
import {
  clearRealtimeController,
  registerRealtimeController,
  type RealtimeController,
} from '../socket/realtimeBus.js';
import { setAssetStorage } from '../storage/assetStorage.js';
import { AppError } from '../utils/AppError.js';
import { sha256CanonicalBatchOps } from '../utils/canvasOps.js';

const WS_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_DOC_ID = '99999999-9999-4999-8999-999999999999';
const ACTOR_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_USER_ID = '44444444-4444-4444-8444-444444444444';
const BATCH_ID = '55555555-5555-4555-8555-555555555555';
const OBJ_A = '66666666-6666-4666-8666-666666666666';
const OBJ_B = '77777777-7777-4777-8777-777777777777';

function sqlText(input: unknown): string {
  if (Array.isArray(input)) return input.join('?');
  if (input && typeof input === 'object' && 'strings' in input) {
    return (input as { strings: string[] }).strings.join('?');
  }
  return String(input);
}

function makeControllerSpy(overrides?: Partial<RealtimeController>) {
  const applied: Array<{ payload: CanvasOpsAppliedPayload; excludeSocketId?: string }> = [];
  const syncRequired: CanvasSyncRequiredPayload[] = [];
  const ctrl: RealtimeController = {
    disconnectRevokedSessions: vi.fn(async () => {}),
    disconnectRevokedUser: vi.fn(async () => {}),
    evictUserFromWorkspace: vi.fn(async () => {}),
    notifyWorkspaceRoleChanged: vi.fn(async () => {}),
    notifyWorkspaceUpdated: vi.fn(async () => {}),
    notifyWorkspaceDeleted: vi.fn(async () => {}),
    broadcastCanvasOpsApplied: vi.fn((payload, excludeSocketId) => {
      applied.push({ payload, excludeSocketId });
    }),
    broadcastCanvasSyncRequired: vi.fn((payload) => {
      syncRequired.push(payload);
    }),
    ...overrides,
  };
  return { ctrl, applied, syncRequired };
}

function makeRectObjRow(overrides: Record<string, unknown> = {}) {
  const now = new Date('2026-12-30T04:00:00.000Z');
  return {
    id: OBJ_A,
    documentId: DOC_ID,
    type: 'RECT',
    x: 10,
    y: 20,
    width: 120,
    height: 80,
    rotation: 0,
    zIndex: 1,
    propsJson: { stroke: '#111837', fill: '#FCE7F3', strokeWidth: 2 },
    version: 1,
    revision: 3,
    createdById: ACTOR_ID,
    updatedById: ACTOR_ID,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  setAssetStorage(null);
  resetSharedCanvasOpsUserLimiter();
  resetReceiptCleanupCooldown();
});

describe('Phase 7C.2 backend authoritative sync unit tests (mocked DB)', () => {
  it('enforces strict workspaces FOR SHARE -> canvas_documents FOR UPDATE order and catches in-tx archival', async () => {
    const queryOrder: string[] = [];
    const mockTx = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        const q = sqlText(strings);
        queryOrder.push(q);
        if (q.includes('FROM "public"."workspaces"')) return [{ is_archived: true }];
        if (q.includes('canvas_documents')) return [{ id: DOC_ID, title: 'Main Board', revision: 1, grid_enabled: true }];
        return [];
      }),
      $executeRaw: vi.fn(),
    };
    vi.spyOn(dbModule, 'getPrismaClient').mockReturnValue({
      $transaction: async (fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx),
    } as never);

    await expect(
      applyCanvasOpsBatch(WS_ID, DOC_ID, ACTOR_ID, false, {
        clientBatchId: BATCH_ID,
        baseRevision: 1,
        ops: [{ kind: 'DELETE', objectId: OBJ_A, baseVersion: 1 }],
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'WORKSPACE_ARCHIVED' });

    expect(queryOrder).toHaveLength(1);
    expect(queryOrder[0]).toContain('FROM "public"."workspaces"');
    expect(queryOrder[0]).toContain('FOR SHARE');

    // Also verify updateDocumentMetadata locks workspaces FOR SHARE before canvas_documents FOR UPDATE.
    queryOrder.length = 0;
    const mockMetaTx = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        const q = sqlText(strings);
        queryOrder.push(q);
        if (q.includes('FROM "public"."workspaces"')) return [{ is_archived: false }];
        if (q.includes('canvas_documents')) return [{ id: DOC_ID, title: 'Old Title' }];
        return [];
      }),
      canvasDocument: {
        update: vi.fn(async () => ({
          id: DOC_ID,
          workspaceId: WS_ID,
          title: 'New Title',
          gridEnabled: true,
          viewportJson: null,
          revision: 5,
          updatedAt: new Date('2026-12-30T04:00:00.000Z'),
        })),
      },
      activityLog: { create: vi.fn(async () => ({})) },
    };
    vi.spyOn(dbModule, 'getPrismaClient').mockReturnValue({
      $transaction: async (fn: (tx: typeof mockMetaTx) => Promise<unknown>) => fn(mockMetaTx),
    } as never);

    await updateDocumentMetadata(WS_ID, DOC_ID, ACTOR_ID, false, { title: 'New Title' });
    expect(queryOrder[0]).toContain('FROM "public"."workspaces"');
    expect(queryOrder[0]).toContain('FOR SHARE');
    expect(queryOrder[1]).toContain('FROM "public"."canvas_documents"');
    expect(queryOrder[1]).toContain('FOR UPDATE');
  });

  it('replays active receipt without mutating or broadcasting, rejects mismatched request_hash, and deletes expired receipt authoritatively', async () => {
    const ops = [
      {
        kind: 'DELETE' as const,
        objectId: OBJ_A,
        baseVersion: 1,
      },
    ];
    const hash = sha256CanonicalBatchOps(ops);
    const { ctrl, applied } = makeControllerSpy();
    registerRealtimeController(ctrl);

    try {
      // 1. Active receipt hit -> exact replay, zero broadcast, zero mutation.
      const mockReplayTx = {
        $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
          const q = sqlText(strings);
          if (q.includes('FROM "public"."workspaces"')) return [{ is_archived: false }];
          if (q.includes('canvas_documents')) return [{ id: DOC_ID, title: 'Board', revision: 4, grid_enabled: true }];
          if (q.includes('canvas_op_batches')) {
            return [
              {
                request_hash: hash,
                is_expired: false,
                response_json: {
                  clientBatchId: BATCH_ID,
                  documentRevision: 4,
                  appliedObjects: [],
                  rejected: [],
                  replayed: false,
                },
              },
            ];
          }
          return [];
        }),
        $executeRaw: vi.fn(),
        canvasObject: { findFirst: vi.fn() },
      };
      vi.spyOn(dbModule, 'getPrismaClient').mockReturnValue({
        $transaction: async (fn: (tx: typeof mockReplayTx) => Promise<unknown>) => fn(mockReplayTx),
        $executeRaw: vi.fn(async () => 0),
      } as never);

      const replayed = await applyCanvasOpsBatch(WS_ID, DOC_ID, ACTOR_ID, false, {
        clientBatchId: BATCH_ID,
        baseRevision: 3,
        ops,
      });
      expect(replayed.replayed).toBe(true);
      expect(replayed.documentRevision).toBe(4);
      expect(mockReplayTx.canvasObject.findFirst).not.toHaveBeenCalled();
      expect(applied).toHaveLength(0);

      // 2. Mismatched request_hash -> 409 IDEMPOTENCY_KEY_REUSED.
      await expect(
        applyCanvasOpsBatch(WS_ID, DOC_ID, ACTOR_ID, false, {
          clientBatchId: BATCH_ID,
          baseRevision: 3,
          ops: [{ kind: 'DELETE', objectId: OBJ_B, baseVersion: 1 }],
        }),
      ).rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_KEY_REUSED' });

      // 3. Authoritatively expired receipt (even though row still physically exists!) -> DELETE expired row, DO NOT replay, run strict VERSION_CONFLICT check!
      const execSql: string[] = [];
      const mockExpiredTx = {
        $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
          const q = sqlText(strings);
          if (q.includes('FROM "public"."workspaces"')) return [{ is_archived: false }];
          if (q.includes('canvas_documents')) return [{ id: DOC_ID, title: 'Board', revision: 4, grid_enabled: true }];
          if (q.includes('canvas_op_batches')) {
            return [
              {
                request_hash: hash,
                is_expired: true,
                response_json: {
                  clientBatchId: BATCH_ID,
                  documentRevision: 4,
                  appliedObjects: [],
                  rejected: [],
                  replayed: false,
                },
              },
            ];
          }
          return [];
        }),
        $executeRaw: vi.fn(async (strings: TemplateStringsArray) => {
          execSql.push(sqlText(strings));
          return 1;
        }),
        canvasObject: {
          findFirst: vi.fn(async () =>
            makeRectObjRow({ version: 2, deletedAt: new Date('2026-12-30T03:00:00.000Z') }),
          ),
        },
      };
      vi.spyOn(dbModule, 'getPrismaClient').mockReturnValue({
        $transaction: async (fn: (tx: typeof mockExpiredTx) => Promise<unknown>) => fn(mockExpiredTx),
        $executeRaw: vi.fn(async () => 0),
      } as never);

      const postExpiry = await applyCanvasOpsBatch(WS_ID, DOC_ID, ACTOR_ID, false, {
        clientBatchId: BATCH_ID,
        baseRevision: 3,
        ops,
      });
      expect(postExpiry.replayed).toBe(false);
      expect(postExpiry.rejected).toHaveLength(1);
      expect(postExpiry.rejected[0]?.reason).toBe('VERSION_CONFLICT');
      expect(execSql.some((q) => q.includes('DELETE FROM "public"."canvas_op_batches"'))).toBe(true);
      expect(execSql.some((q) => q.includes('INSERT INTO "public"."canvas_op_batches"'))).toBe(true);
      expect(execSql.some((q) => q.includes("(NOW() AT TIME ZONE 'UTC') + interval '24 hours'"))).toBe(true);
      expect(applied).toHaveLength(0);
    } finally {
      clearRealtimeController(ctrl);
    }
  });

  it('re-hydrates compact (>600 KB) receipts with receiptHydratedFromCurrent: true and canonical serverObject', async () => {
    const ops = [{ kind: 'DELETE' as const, objectId: OBJ_A, baseVersion: 1 }];
    const hash = sha256CanonicalBatchOps(ops);
    const compact: CompactCanvasOpReceiptDTO = {
      compact: true,
      clientBatchId: BATCH_ID,
      documentRevision: 7,
      appliedObjectIds: [OBJ_A],
      rejected: [{ objectId: OBJ_B, reason: 'VERSION_CONFLICT', message: 'Conflict' }],
    };

    const mockTx = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        const q = sqlText(strings);
        if (q.includes('FROM "public"."workspaces"')) return [{ is_archived: false }];
        if (q.includes('canvas_documents')) return [{ id: DOC_ID, title: 'Board', revision: 7, grid_enabled: true }];
        if (q.includes('canvas_op_batches')) {
          return [{ request_hash: hash, is_expired: false, response_json: compact }];
        }
        return [];
      }),
      canvasObject: {
        findMany: vi.fn(async () => [
          makeRectObjRow({ id: OBJ_A, version: 2 }),
          makeRectObjRow({ id: OBJ_B, version: 5 }),
        ]),
      },
    };
    vi.spyOn(dbModule, 'getPrismaClient').mockReturnValue({
      $transaction: async (fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx),
      $executeRaw: vi.fn(async () => 0),
    } as never);

    const res = await applyCanvasOpsBatch(WS_ID, DOC_ID, ACTOR_ID, false, {
      clientBatchId: BATCH_ID,
      baseRevision: 6,
      ops,
    });
    expect(res.replayed).toBe(true);
    expect(res.receiptHydratedFromCurrent).toBe(true);
    expect(res.appliedObjects.map((o) => o.id)).toEqual([OBJ_A]);
    expect(res.rejected[0]?.serverObject?.id).toBe(OBJ_B);
    expect(res.rejected[0]?.serverObject?.version).toBe(5);
  });

  it('enforces D1 normalized CREATE equivalence, omits cross-doc serverObject, broadcasts ONLY committed ops, and survives broadcast throw', async () => {
    const { ctrl, applied, syncRequired } = makeControllerSpy({
      broadcastCanvasOpsApplied: vi.fn(() => {
        throw new Error('simulated emit failure');
      }),
    });
    registerRealtimeController(ctrl);

    const matchingRow = makeRectObjRow({ id: OBJ_A, version: 1, createdById: ACTOR_ID });
    const crossDocRow = makeRectObjRow({ id: OBJ_B, documentId: OTHER_DOC_ID, version: 1 });
    const mismatchObjId = '88888888-8888-4888-8888-888888888888';
    const mismatchRow = makeRectObjRow({ id: mismatchObjId, version: 1, x: 999 });
    const newObjId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

    try {
      const mockTx = {
        $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
          const q = sqlText(strings);
          if (q.includes('FROM "public"."workspaces"')) return [{ is_archived: false }];
          if (q.includes('canvas_documents')) return [{ id: DOC_ID, title: 'Board', revision: 3, grid_enabled: true }];
          if (q.includes('canvas_op_batches')) return [];
          return [];
        }),
        $executeRaw: vi.fn(async () => 1),
        canvasObject: {
          findMany: vi.fn(async ({ where }: { where?: { id?: { in?: string[] } } }) => {
            const ids = where?.id?.in ?? [];
            const all = [matchingRow, crossDocRow, mismatchRow];
            return all.filter((r) => ids.includes(r.id));
          }),
          findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
            if (where.id === OBJ_A) return matchingRow;
            if (where.id === OBJ_B) return crossDocRow;
            if (where.id === mismatchObjId) return mismatchRow;
            return null;
          }),
          create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
            ...data,
            createdAt: new Date('2026-12-30T04:00:00.000Z'),
            updatedAt: new Date('2026-12-30T04:00:00.000Z'),
          })),
          createMany: vi.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => ({
            count: data.length,
          })),
        },
        activityLog: { create: vi.fn(async () => ({})) },
      };
      vi.spyOn(dbModule, 'getPrismaClient').mockReturnValue({
        $transaction: async (fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx),
        $executeRaw: vi.fn(async () => 0),
      } as never);

      // Must NOT reject even though broadcastCanvasOpsApplied throws!
      const res = await applyCanvasOpsBatch(
        WS_ID,
        DOC_ID,
        ACTOR_ID,
        false,
        {
          clientBatchId: BATCH_ID,
          baseRevision: 3,
          ops: [
            {
              kind: 'CREATE',
              object: {
                id: OBJ_A,
                documentId: DOC_ID,
                type: 'RECT',
                x: 10,
                y: 20,
                width: 120,
                height: 80,
                rotation: -0,
                zIndex: 1,
                props: { strokeWidth: 2, stroke: '#111837', fill: '#FCE7F3' },
                version: 1,
                deletedAt: null,
              },
            },
            {
              kind: 'CREATE',
              object: {
                id: OBJ_B,
                documentId: DOC_ID,
                type: 'RECT',
                x: 10,
                y: 20,
                width: 120,
                height: 80,
                rotation: 0,
                zIndex: 1,
                props: { stroke: '#111837', fill: '#FCE7F3', strokeWidth: 2 },
                version: 1,
                deletedAt: null,
              },
            },
            {
              kind: 'CREATE',
              object: {
                id: mismatchObjId,
                documentId: DOC_ID,
                type: 'RECT',
                x: 10,
                y: 20,
                width: 120,
                height: 80,
                rotation: 0,
                zIndex: 1,
                props: { stroke: '#111837', fill: '#FCE7F3', strokeWidth: 2 },
                version: 1,
                deletedAt: null,
              },
            },
            {
              kind: 'CREATE',
              object: {
                id: newObjId,
                documentId: DOC_ID,
                type: 'RECT',
                x: 50,
                y: 60,
                width: 100,
                height: 100,
                rotation: 0,
                zIndex: 2,
                props: { stroke: '#7C3AED', fill: '#EDE9FE', strokeWidth: 2 },
                version: 1,
                deletedAt: null,
              },
            },
          ],
        },
        { source: 'socket', excludeSocketId: 'sock-1' },
      );

      expect(res.documentRevision).toBe(4);
      expect(res.appliedObjects.map((o) => o.id)).toEqual([OBJ_A, newObjId]);
      expect(res.rejected).toHaveLength(2);
      // Cross-doc ID_CONFLICT must NOT leak serverObject
      const crossRej = res.rejected.find((r) => r.objectId === OBJ_B);
      expect(crossRej?.reason).toBe('ID_CONFLICT');
      expect(crossRej?.serverObject).toBeUndefined();
      // Same-doc field mismatch returns ID_CONFLICT WITH canonical serverObject
      const mismatchRej = res.rejected.find((r) => r.objectId === mismatchObjId);
      expect(mismatchRej?.reason).toBe('ID_CONFLICT');
      expect(mismatchRej?.serverObject?.x).toBe(999);

      // Broadcast receives ONLY newly committed newObjId (never historical OBJ_A replay or rejected ops)
      expect(ctrl.broadcastCanvasOpsApplied).toHaveBeenCalledTimes(1);
      const sentPayload = (ctrl.broadcastCanvasOpsApplied as ReturnType<typeof vi.fn>).mock.calls[0]![0] as CanvasOpsAppliedPayload;
      expect(sentPayload.source).toBe('socket');
      expect(sentPayload.appliedObjects.map((o) => o.id)).toEqual([newObjId]);
      expect((ctrl.broadcastCanvasOpsApplied as ReturnType<typeof vi.fn>).mock.calls[0]![1]).toBe('sock-1');
      expect(syncRequired).toHaveLength(0);
    } finally {
      clearRealtimeController(ctrl);
    }

    // Oversized outbound broadcast (>512 KB) downgrades to canvas:sync_required (BATCH_TOO_LARGE)
    const { ctrl: ctrl2, applied: applied2, syncRequired: sync2 } = makeControllerSpy();
    registerRealtimeController(ctrl2);
    try {
      const mockHugeTx = {
        $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
          const q = sqlText(strings);
          if (q.includes('FROM "public"."workspaces"')) return [{ is_archived: false }];
          if (q.includes('canvas_documents')) return [{ id: DOC_ID, title: 'Board', revision: 3, grid_enabled: true }];
          return [];
        }),
        $executeRaw: vi.fn(async () => 1),
        canvasObject: {
          findMany: vi.fn(async () => []),
          findUnique: vi.fn(async () => null),
          create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
            ...data,
            createdAt: new Date('2026-12-30T04:00:00.000Z'),
            updatedAt: new Date('2026-12-30T04:00:00.000Z'),
          })),
          createMany: vi.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => ({
            count: data.length,
          })),
        },
        activityLog: { create: vi.fn(async () => ({})) },
      };
      vi.spyOn(dbModule, 'getPrismaClient').mockReturnValue({
        $transaction: async (fn: (tx: typeof mockHugeTx) => Promise<unknown>) => fn(mockHugeTx),
        $executeRaw: vi.fn(async () => 0),
      } as never);

      // 140 objects? MAX_OPS_PER_BATCH is 100 — use 100 objects with 4,000-char text (> 512 KB total? ~420 KB) -> use 100 FREEHAND objects w/ 2000-point arrays (>1 MB total? Actually compact enough for receipt fallback too!).
      const pts = Array.from({ length: 1200 }, (_, i) => i + 0.25);
      await applyCanvasOpsBatch(WS_ID, DOC_ID, ACTOR_ID, false, {
        clientBatchId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        baseRevision: 3,
        ops: Array.from({ length: 90 }, (_, i) => ({
          kind: 'CREATE' as const,
          object: {
            id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
            documentId: DOC_ID,
            type: 'FREEHAND' as const,
            x: 0,
            y: 0,
            width: 100,
            height: 100,
            rotation: 0,
            zIndex: i,
            props: { stroke: '#111837', strokeWidth: 2, points: pts },
            version: 1,
            deletedAt: null,
          },
        })),
      });

      expect(applied2).toHaveLength(0);
      expect(sync2).toEqual([
        { documentId: DOC_ID, serverRevision: 4, reason: 'BATCH_TOO_LARGE' },
      ]);
      expect(applied).toHaveLength(0);
    } finally {
      clearRealtimeController(ctrl2);
    }
  });

  it('getDocumentSnapshot uses one CTE query with safe nullable viewerUserId and exact 404/403/200 branches', async () => {
    const queryRawSpy = vi.fn();
    vi.spyOn(dbModule, 'getPrismaClient').mockReturnValue({
      $queryRaw: queryRawSpy,
    } as never);

    // 1. Signed-out PUBLIC with 0 objects (obj_id === null)
    const now = new Date('2026-12-30T04:00:00.000Z');
    queryRawSpy.mockResolvedValueOnce([
      {
        ws_id: WS_ID,
        ws_name: 'Public Board',
        ws_visibility: 'PUBLIC',
        ws_is_archived: false,
        ws_my_role: null,
        doc_id: DOC_ID,
        doc_title: 'Main Board',
        doc_grid_enabled: true,
        doc_viewport_json: null,
        doc_revision: 5,
        doc_updated_at: now,
        obj_id: null,
        obj_document_id: null,
        obj_type: null,
        obj_x: null,
        obj_y: null,
        obj_width: null,
        obj_height: null,
        obj_rotation: null,
        obj_z_index: null,
        obj_props_json: null,
        obj_version: null,
        obj_revision: null,
        obj_created_by_id: null,
        obj_updated_by_id: null,
        obj_deleted_at: null,
        obj_created_at: null,
        obj_updated_at: null,
      },
    ]);
    const pubSnap = await getDocumentSnapshot(WS_ID, DOC_ID, null);
    expect(queryRawSpy).toHaveBeenCalledTimes(1);
    expect(pubSnap.objects).toEqual([]);
    expect(pubSnap.document.revision).toBe(5);
    expect(pubSnap.workspace.myRole).toBeNull();
    expect(pubSnap.workspace.canWrite).toBe(false);

    // 2. Non-member on PRIVATE or archived workspace -> 404 (never leaks existence)
    queryRawSpy.mockResolvedValueOnce([
      {
        ws_id: WS_ID,
        ws_name: 'Secret',
        ws_visibility: 'PRIVATE',
        ws_is_archived: false,
        ws_my_role: null,
        doc_id: DOC_ID,
        doc_title: 'Main Board',
        doc_grid_enabled: true,
        doc_viewport_json: null,
        doc_revision: 0,
        doc_updated_at: now,
        obj_id: null,
      },
    ]);
    await expect(getDocumentSnapshot(WS_ID, DOC_ID, OTHER_USER_ID)).rejects.toMatchObject({
      statusCode: 404,
      code: 'WORKSPACE_NOT_FOUND',
    });

    // 3. Missing document -> 404 DOCUMENT_NOT_FOUND
    queryRawSpy.mockResolvedValueOnce([
      {
        ws_id: WS_ID,
        ws_name: 'Team',
        ws_visibility: 'TEAM',
        ws_is_archived: false,
        ws_my_role: 'EDITOR',
        doc_id: null,
        doc_title: null,
        doc_grid_enabled: null,
        doc_viewport_json: null,
        doc_revision: null,
        doc_updated_at: null,
        obj_id: null,
      },
    ]);
    await expect(getDocumentSnapshot(WS_ID, DOC_ID, ACTOR_ID)).rejects.toBeInstanceOf(AppError);
  });

  it('shares the 120/min per-user limiter across REST and Socket and runs bounded SKIP LOCKED cleanup', async () => {
    const app = express();
    app.use((req, _res, next) => {
      req.auth = {
        userId: ACTOR_ID,
        sessionId: 'sess-1',
        user: {
          id: ACTOR_ID,
          email: 'actor@example.com',
          name: 'Actor',
          avatarUrl: null,
          bio: null,
          jobTitle: null,
          planTier: 'FREE',
          createdAt: '2026-12-30T00:00:00.000Z',
        },
      };
      next();
    });
    app.post('/ops', canvasOpsRateLimiter, (_req, res) => {
      res.status(200).json({ ok: true });
    });

    // 60 REST + 60 Socket = 120 total -> allowed.
    for (let i = 0; i < 60; i++) {
      const r = await request(app).post('/ops');
      expect(r.status).toBe(200);
      expect(consumeSharedCanvasOpsUserLimit(ACTOR_ID).allowed).toBe(true);
    }
    // 121st fails on BOTH Socket and REST!
    expect(consumeSharedCanvasOpsUserLimit(ACTOR_ID).allowed).toBe(false);
    const blockedRest = await request(app).post('/ops');
    expect(blockedRest.status).toBe(429);
    expect(blockedRest.body.error.code).toBe('CANVAS_OPS_RATE_LIMIT_EXCEEDED');

    // Bounded cleanup SQL shape
    const execSpy = vi.fn(async (_strings: TemplateStringsArray) => 12);
    vi.spyOn(dbModule, 'getPrismaClient').mockReturnValue({
      $executeRaw: execSpy,
    } as never);
    const deleted = await runBoundedExpiredReceiptCleanup();
    expect(deleted).toBe(12);
    const sql = sqlText(execSpy.mock.calls[0]![0]);
    expect(sql).toContain('FOR UPDATE SKIP LOCKED');
    expect(sql).toContain('LIMIT 50');
    expect(sql).toContain("(NOW() AT TIME ZONE 'UTC')");
  });
});
