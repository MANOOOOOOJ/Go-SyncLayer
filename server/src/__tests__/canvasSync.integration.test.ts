import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type {
  CanvasOpsAck,
  CanvasOpsAppliedPayload,
  CanvasSyncRequiredPayload,
  JoinWorkspaceAck,
} from '@synclayer/shared';
import pg from 'pg';
import { io as createClient, type Socket as ClientSocket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { disconnectDatabase, getPrismaClient } from '../config/db.js';
import { env } from '../config/env.js';
import {
  getDocumentSnapshot,
  resetReceiptCleanupCooldown,
  runBoundedExpiredReceiptCleanup,
} from '../services/document.service.js';
import { createSocketServer, type TypedSocketIOServer } from '../socket/index.js';
import {
  assertAllowedTestDatabase,
  createSyntheticTestEmail,
  getSyntheticTestPassword,
  getVerifiedDirectPgConnectionString,
} from './helpers/testTargetGuard.js';

const runLive = env.isDatabaseConfigured && env.isAuthConfigured;
const ALLOWED_ORIGIN = env.allowedOrigins[0] ?? 'http://localhost:5173';

function extractCookieHeader(setCookieHeader: string[] | string | undefined): string {
  const arr = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  return arr.map((c) => c.split(';')[0]!).join('; ');
}

function waitForConnect(socket: ClientSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for socket connect')), 15_000);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function emitJoin(
  socket: ClientSocket,
  payload: { workspaceId: string; documentId: string },
): Promise<JoinWorkspaceAck> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for workspace:join ack')), 15_000);
    socket.emit('workspace:join', payload, (ack: JoinWorkspaceAck) => {
      clearTimeout(timer);
      resolve(ack);
    });
  });
}

function emitCanvasOps(
  socket: ClientSocket,
  payload: Record<string, unknown>,
): Promise<CanvasOpsAck> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for canvas:ops ack')), 25_000);
    socket.emit('canvas:ops', payload, (ack: CanvasOpsAck) => {
      clearTimeout(timer);
      resolve(ack);
    });
  });
}

function waitForEvent<T>(
  socket: ClientSocket,
  event: string,
  predicate?: (payload: T) => boolean,
  timeoutMs = 15_000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Timed out waiting for ${event}`));
    }, timeoutMs);
    const handler = (payload: T) => {
      if (predicate && !predicate(payload)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(payload);
    };
    socket.on(event, handler);
  });
}

function directPgClient(): pg.Client {
  return new pg.Client({ connectionString: getVerifiedDirectPgConnectionString() });
}

describe.skipIf(!runLive)(
  'Phase 7C.4 Authoritative Canvas Sync, Concurrent Idempotency, Expiry, Compact Receipts & Cleanup (live Neon)',
  () => {
    const suffix = Date.now().toString(36);
    const createdUserIds: string[] = [];
    const createdWorkspaceIds: string[] = [];
    const openSockets: ClientSocket[] = [];
    let guardPassed = false;

    let httpServer: http.Server;
    let io: TypedSocketIOServer;
    let app: ReturnType<typeof createApp>;
    let baseUrl = '';

    let agentOwner: ReturnType<typeof request.agent>;
    let agentEditor: ReturnType<typeof request.agent>;
    let agentOutsider: ReturnType<typeof request.agent>;
    let ownerId = '';
    let ownerCookie = '';
    let editorCookie = '';
    let privateWsId = '';
    let privateDocId = '';
    let publicWsId = '';
    let publicDocId = '';

    function connectSocket(cookieHeader: string): ClientSocket {
      const sock = createClient(baseUrl, {
        transports: ['websocket', 'polling'],
        reconnection: false,
        extraHeaders: {
          Origin: ALLOWED_ORIGIN,
          ...(cookieHeader ? { Cookie: cookieHeader } : {}),
        },
      });
      openSockets.push(sock);
      return sock;
    }

    beforeAll(async () => {
      assertAllowedTestDatabase();
      guardPassed = true;
      resetReceiptCleanupCooldown();
      // Register Express BEFORE Socket.IO attaches so Engine.IO intercepts /socket.io/* polling.
      let getConnectedClients = () => 0;
      app = createApp(() => getConnectedClients());
      httpServer = http.createServer(app);
      io = createSocketServer(httpServer, { sessionRecheckIntervalMs: 60_000 });
      getConnectedClients = () => io.engine.clientsCount;

      await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
      baseUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;

      agentOwner = request.agent(app);
      agentEditor = request.agent(app);
      agentOutsider = request.agent(app);

      const reg = async (agent: ReturnType<typeof request.agent>, label: string) => {
        const res = await agent.post('/api/auth/register').send({
          name: `P7C ${label}`,
          email: createSyntheticTestEmail(`p7c-${label}`),
          password: getSyntheticTestPassword('primary'),
        });
        expect(res.status).toBe(201);
        const id = res.body.data.user.id as string;
        createdUserIds.push(id);
        return { id, cookie: extractCookieHeader(res.headers['set-cookie']) };
      };

      const owner = await reg(agentOwner, 'owner');
      const editor = await reg(agentEditor, 'editor');
      await reg(agentOutsider, 'outsider');
      ownerId = owner.id;
      ownerCookie = owner.cookie;
      editorCookie = editor.cookie;

      const wsPriv = await agentOwner
        .post('/api/workspaces')
        .send({ name: `P7C Private ${suffix}`, visibility: 'PRIVATE' });
      expect(wsPriv.status).toBe(201);
      privateWsId = wsPriv.body.data.workspace.id;
      privateDocId = wsPriv.body.data.workspace.primaryDocumentId;
      createdWorkspaceIds.push(privateWsId);

      const inv = await agentOwner
        .post(`/api/workspaces/${privateWsId}/invitations`)
        .send({ role: 'EDITOR', maxUses: 1, expiresInHours: 24 });
      expect(inv.status).toBe(201);
      expect(
        (await agentEditor.post('/api/invitations/accept').send({ token: inv.body.data.rawToken }))
          .status,
      ).toBe(200);

      const wsPub = await agentOwner
        .post('/api/workspaces')
        .send({ name: `P7C Public ${suffix}`, visibility: 'PUBLIC' });
      expect(wsPub.status).toBe(201);
      publicWsId = wsPub.body.data.workspace.id;
      publicDocId = wsPub.body.data.workspace.primaryDocumentId;
      createdWorkspaceIds.push(publicWsId);
    }, 120_000);

    afterAll(async () => {
      for (const s of openSockets) s.disconnect();
      if (io) await new Promise<void>((r) => io.close(() => r()));
      if (httpServer?.listening) await new Promise<void>((r) => httpServer.close(() => r()));
      resetReceiptCleanupCooldown();
      if (!guardPassed) return;
      const db = getPrismaClient();
      if (createdWorkspaceIds.length > 0) {
        await db.workspace.deleteMany({ where: { id: { in: createdWorkspaceIds } } });
      }
      if (createdUserIds.length > 0) {
        await db.user.deleteMany({ where: { id: { in: createdUserIds } } });
      }
      await disconnectDatabase();
    }, 60_000);

    it(
      'verifies live PostgreSQL catalog metadata for canvas_op_batches (columns, PK, index, FKs)',
      async () => {
        const db = getPrismaClient();
        const cols = await db.$queryRaw<
          Array<{ column_name: string; data_type: string; is_nullable: string; char_len: number | null }>
        >`
          SELECT column_name, data_type, is_nullable, character_maximum_length AS char_len
          FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'canvas_op_batches'
          ORDER BY ordinal_position
        `;
        const constraints = await db.$queryRaw<
          Array<{ conname: string; contype: string; def: string }>
        >`
          SELECT conname, contype::text AS contype, pg_get_constraintdef(oid) AS def
          FROM pg_constraint
          WHERE conrelid = 'public.canvas_op_batches'::regclass
          ORDER BY conname
        `;
        const indexes = await db.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
          SELECT indexname, indexdef
          FROM pg_indexes
          WHERE schemaname = 'public' AND tablename = 'canvas_op_batches'
          ORDER BY indexname
        `;

        console.log('[7C4-EVIDENCE] schema_catalog', JSON.stringify({ cols, constraints, indexes }));

        expect(cols).toEqual([
          { column_name: 'document_id', data_type: 'uuid', is_nullable: 'NO', char_len: null },
          { column_name: 'actor_id', data_type: 'uuid', is_nullable: 'NO', char_len: null },
          { column_name: 'client_batch_id', data_type: 'uuid', is_nullable: 'NO', char_len: null },
          { column_name: 'request_hash', data_type: 'character', is_nullable: 'NO', char_len: 64 },
          { column_name: 'document_revision', data_type: 'integer', is_nullable: 'NO', char_len: null },
          { column_name: 'accepted_count', data_type: 'integer', is_nullable: 'NO', char_len: null },
          { column_name: 'response_json', data_type: 'jsonb', is_nullable: 'NO', char_len: null },
          { column_name: 'created_at', data_type: 'timestamp without time zone', is_nullable: 'NO', char_len: null },
          { column_name: 'expires_at', data_type: 'timestamp without time zone', is_nullable: 'NO', char_len: null },
        ]);
        expect(constraints.some((c) => c.contype === 'p' && c.def === 'PRIMARY KEY (document_id, actor_id, client_batch_id)')).toBe(true);
        expect(constraints.some((c) => c.contype === 'f' && c.def.includes('REFERENCES canvas_documents(id) ON UPDATE CASCADE ON DELETE CASCADE'))).toBe(true);
        expect(constraints.some((c) => c.contype === 'f' && c.def.includes('REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE'))).toBe(true);
        expect(indexes.some((i) => i.indexname === 'canvas_op_batches_expires_at_idx')).toBe(true);
      },
      60_000,
    );

    it(
      'serializes concurrent identical batches (1 commit, 2 replays, 1 rev bump, 1 broadcast), rejects key reuse with different payload, and replays canonical key-reordered payload',
      async () => {
        const db = getPrismaClient();
        const sOwner = connectSocket(ownerCookie);
        const sEditor = connectSocket(editorCookie);
        await Promise.all([waitForConnect(sOwner), waitForConnect(sEditor)]);
        expect((await emitJoin(sOwner, { workspaceId: privateWsId, documentId: privateDocId })).ok).toBe(true);
        expect((await emitJoin(sEditor, { workspaceId: privateWsId, documentId: privateDocId })).ok).toBe(true);

        const senderEchoes: CanvasOpsAppliedPayload[] = [];
        const peerEvents: CanvasOpsAppliedPayload[] = [];
        const onOwnerApplied = (p: CanvasOpsAppliedPayload) => senderEchoes.push(p);
        const onEditorApplied = (p: CanvasOpsAppliedPayload) => peerEvents.push(p);
        sOwner.on('canvas:ops_applied', onOwnerApplied);
        sEditor.on('canvas:ops_applied', onEditorApplied);

        const batchId = crypto.randomUUID();
        const objId = crypto.randomUUID();
        const op = {
          kind: 'CREATE' as const,
          object: {
            id: objId,
            documentId: privateDocId,
            type: 'RECT' as const,
            x: 120,
            y: 140,
            width: 160,
            height: 100,
            rotation: 0,
            zIndex: 1,
            props: { stroke: '#7C3AED', fill: '#EDE9FE', strokeWidth: 2, cornerRadius: 8 },
            version: 1,
            deletedAt: null,
          },
        };

        // Fire 3 concurrent requests across BOTH Socket.IO and REST with identical (docId, actorId, clientBatchId)!
        const [r1, r2, r3] = await Promise.all([
          emitCanvasOps(sOwner, {
            documentId: privateDocId,
            clientBatchId: batchId,
            baseRevision: 0,
            ops: [op],
          }),
          emitCanvasOps(sOwner, {
            documentId: privateDocId,
            clientBatchId: batchId,
            baseRevision: 0,
            ops: [op],
          }),
          agentOwner
            .post(`/api/workspaces/${privateWsId}/documents/${privateDocId}/ops`)
            .send({ clientBatchId: batchId, baseRevision: 0, ops: [op] }),
        ]);

        // Allow any trailing broadcast packets to settle.
        await new Promise((r) => setTimeout(r, 300));

        expect(r1.ok).toBe(true);
        expect(r2.ok).toBe(true);
        expect(r3.status).toBe(200);
        if (!r1.ok || !r2.ok) throw new Error('unreachable');

        const outcomes = [
          { src: 'sock1', replayed: r1.data.replayed, rev: r1.data.documentRevision },
          { src: 'sock2', replayed: r2.data.replayed, rev: r2.data.documentRevision },
          { src: 'rest', replayed: r3.body.data.replayed as boolean, rev: r3.body.data.documentRevision as number },
        ];
        expect(outcomes.filter((o) => !o.replayed)).toHaveLength(1);
        expect(outcomes.filter((o) => o.replayed)).toHaveLength(2);
        expect(outcomes.every((o) => o.rev === 1)).toBe(true);

        const docRow = await db.canvasDocument.findUniqueOrThrow({ where: { id: privateDocId } });
        const objCount = await db.canvasObject.count({ where: { id: objId } });
        const receiptCount = await db.canvasOpBatch.count({
          where: { documentId: privateDocId, actorId: ownerId, clientBatchId: batchId },
        });
        const activityCount = await db.activityLog.count({
          where: { workspaceId: privateWsId, entityId: privateDocId },
        });

        expect(docRow.revision).toBe(1);
        expect(objCount).toBe(1);
        expect(receiptCount).toBe(1);
        expect(activityCount).toBe(1);
        expect(senderEchoes.filter((e) => e.clientBatchId === batchId)).toHaveLength(0);
        expect(peerEvents.filter((e) => e.clientBatchId === batchId)).toHaveLength(1);

        // Key-reordered identical payload MUST canonicalize to identical SHA-256 hash and replay cleanly.
        const reorderedAck = await emitCanvasOps(sOwner, {
          documentId: privateDocId,
          clientBatchId: batchId,
          baseRevision: 99, // intentionally excluded from request_hash
          ops: [
            {
              kind: 'CREATE',
              object: {
                deletedAt: null,
                version: 1,
                props: { cornerRadius: 8, strokeWidth: 2, fill: '#EDE9FE', stroke: '#7C3AED' },
                zIndex: 1,
                rotation: 0,
                height: 100,
                width: 160,
                y: 140,
                x: 120,
                type: 'RECT',
                documentId: privateDocId,
                id: objId,
              },
            },
          ],
        });
        expect(reorderedAck.ok).toBe(true);
        if (reorderedAck.ok) {
          expect(reorderedAck.data.replayed).toBe(true);
          expect(reorderedAck.data.documentRevision).toBe(1);
        }

        // Same clientBatchId with DIFFERENT payload -> 409 IDEMPOTENCY_KEY_REUSED (both REST & Socket).
        const reuseRest = await agentOwner
          .post(`/api/workspaces/${privateWsId}/documents/${privateDocId}/ops`)
          .send({
            clientBatchId: batchId,
            baseRevision: 1,
            ops: [{ kind: 'DELETE', objectId: objId, baseVersion: 1 }],
          });
        expect(reuseRest.status).toBe(409);
        expect(reuseRest.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');

        const reuseSock = await emitCanvasOps(sOwner, {
          documentId: privateDocId,
          clientBatchId: batchId,
          baseRevision: 1,
          ops: [{ kind: 'DELETE', objectId: objId, baseVersion: 1 }],
        });
        expect(reuseSock.ok).toBe(false);
        if (!reuseSock.ok) {
          expect(reuseSock.error).toBe('IDEMPOTENCY_KEY_REUSED');
          expect(reuseSock.retryable).toBe(false);
        }

        // Concurrent race with a brand-new clientBatchId: identical vs different payload.
        const conflictBatchId = crypto.randomUUID();
        const [kA, kB] = await Promise.all([
          agentOwner
            .post(`/api/workspaces/${privateWsId}/documents/${privateDocId}/ops`)
            .send({
              clientBatchId: conflictBatchId,
              baseRevision: 1,
              ops: [{ kind: 'UPDATE', objectId: objId, baseVersion: 1, patch: { x: 200 } }],
            }),
          agentOwner
            .post(`/api/workspaces/${privateWsId}/documents/${privateDocId}/ops`)
            .send({
              clientBatchId: conflictBatchId,
              baseRevision: 1,
              ops: [{ kind: 'UPDATE', objectId: objId, baseVersion: 1, patch: { x: 300 } }],
            }),
        ]);
        const statuses = [kA.status, kB.status].sort((a, b) => a - b);
        expect(statuses).toEqual([200, 409]);
        const loser = kA.status === 409 ? kA : kB;
        expect(loser.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');

        console.log(
          '[7C4-EVIDENCE] concurrent_idempotency',
          JSON.stringify({
            outcomes,
            docRevision: docRow.revision,
            objCount,
            receiptCount,
            activityCount,
            senderEchoesForBatchId: senderEchoes.filter((e) => e.clientBatchId === batchId).length,
            peerBroadcastsForBatchId: peerEvents.filter((e) => e.clientBatchId === batchId).length,
            reorderedReplayed: reorderedAck.ok ? reorderedAck.data.replayed : false,
            concurrentKeyReuseStatuses: statuses,
          }),
        );

        sOwner.off('canvas:ops_applied', onOwnerApplied);
        sEditor.off('canvas:ops_applied', onEditorApplied);
        sOwner.disconnect();
        sEditor.disconnect();
      },
      120_000,
    );

    it(
      'enforces authoritative UTC expires_at (never replays expired rows), D1 CREATE equivalence vs ID_CONFLICT, zero quiet adoption on expired UPDATE/DELETE, and concurrent expired-batch retry',
      async () => {
        const db = getPrismaClient();

        // Read current doc revision (should be 2 from previous test)
        const startDoc = await db.canvasDocument.findUniqueOrThrow({ where: { id: privateDocId } });
        const startRev = startDoc.revision;

        // Seed object via owner batch C1
        const createBatchId = crypto.randomUUID();
        const itemId = crypto.randomUUID();
        const createOp = {
          kind: 'CREATE' as const,
          object: {
            id: itemId,
            documentId: privateDocId,
            type: 'TEXT' as const,
            x: 50,
            y: 60,
            width: 140,
            height: 40,
            rotation: 0,
            zIndex: 2,
            props: { text: 'Expiry Target', fill: '#111837', fontSize: 16 },
            version: 1,
            deletedAt: null,
          },
        };
        const initCreate = await agentOwner
          .post(`/api/workspaces/${privateWsId}/documents/${privateDocId}/ops`)
          .send({ clientBatchId: createBatchId, baseRevision: startRev, ops: [createOp] });
        expect(initCreate.status).toBe(200);
        const revAfterCreate = initCreate.body.data.documentRevision as number;
        expect(revAfterCreate).toBe(startRev + 1);

        // Force receipt expired WITHOUT running cleanup!
        await db.$executeRaw`
          UPDATE "public"."canvas_op_batches"
          SET "expires_at" = (NOW() AT TIME ZONE 'UTC') - interval '10 minutes'
          WHERE "document_id" = ${privateDocId}::uuid
            AND "actor_id" = ${ownerId}::uuid
            AND "client_batch_id" = ${createBatchId}::uuid
        `;

        // Case A: Concurrent double retry of EXPIRED CREATE batch -> exactly 1 fresh execution (replayed=false, D1 no-op),
        // 1 replay against the freshly inserted +24h receipt (replayed=true), ZERO duplicate row, ZERO rev bump!
        const [expR1, expR2] = await Promise.all([
          agentOwner
            .post(`/api/workspaces/${privateWsId}/documents/${privateDocId}/ops`)
            .send({ clientBatchId: createBatchId, baseRevision: startRev, ops: [createOp] }),
          agentOwner
            .post(`/api/workspaces/${privateWsId}/documents/${privateDocId}/ops`)
            .send({ clientBatchId: createBatchId, baseRevision: startRev, ops: [createOp] }),
        ]);
        expect(expR1.status).toBe(200);
        expect(expR2.status).toBe(200);
        const expFlags = [expR1.body.data.replayed as boolean, expR2.body.data.replayed as boolean];
        expect(expFlags.filter((f) => !f)).toHaveLength(1);
        expect(expFlags.filter((f) => f)).toHaveLength(1);
        expect(expR1.body.data.documentRevision).toBe(revAfterCreate);
        expect(expR2.body.data.documentRevision).toBe(revAfterCreate);
        expect(await db.canvasObject.count({ where: { id: itemId } })).toBe(1);

        const refreshedReceipt = await db.$queryRaw<Array<{ ttl_hours: number; is_expired: boolean }>>`
          SELECT EXTRACT(EPOCH FROM ("expires_at" - (NOW() AT TIME ZONE 'UTC'))) / 3600.0 AS ttl_hours,
                 ("expires_at" <= (NOW() AT TIME ZONE 'UTC')) AS is_expired
          FROM "public"."canvas_op_batches"
          WHERE "document_id" = ${privateDocId}::uuid
            AND "actor_id" = ${ownerId}::uuid
            AND "client_batch_id" = ${createBatchId}::uuid
        `;
        expect(refreshedReceipt[0]?.is_expired).toBe(false);
        expect(Number(refreshedReceipt[0]?.ttl_hours)).toBeGreaterThan(23.9);

        // Case B: Expired CREATE with different props -> D1 ID_CONFLICT (never quietly adopted!)
        const mismatchBatchId = crypto.randomUUID();
        const mismatchCreateOp = {
          kind: 'CREATE' as const,
          object: {
            ...createOp.object,
            props: { text: 'Different Text!', fill: '#111837', fontSize: 16 },
          },
        };
        const idConflictRes = await agentOwner
          .post(`/api/workspaces/${privateWsId}/documents/${privateDocId}/ops`)
          .send({ clientBatchId: mismatchBatchId, baseRevision: revAfterCreate, ops: [mismatchCreateOp] });
        expect(idConflictRes.status).toBe(200);
        expect(idConflictRes.body.data.rejected).toHaveLength(1);
        expect(idConflictRes.body.data.rejected[0].reason).toBe('ID_CONFLICT');
        expect(idConflictRes.body.data.rejected[0].serverObject.props.text).toBe('Expiry Target');
        expect(idConflictRes.body.data.documentRevision).toBe(revAfterCreate);

        // Case C: Owner runs UPDATE v1->v2; force receipt expired; Editor bumps v2->v3;
        // Owner retries expired UPDATE batch (baseVersion=1) -> MUST return VERSION_CONFLICT (NO quiet adoption!).
        const updBatchId = crypto.randomUUID();
        const updOp = {
          kind: 'UPDATE' as const,
          objectId: itemId,
          baseVersion: 1,
          patch: { x: 222 },
        };
        const initUpd = await agentOwner
          .post(`/api/workspaces/${privateWsId}/documents/${privateDocId}/ops`)
          .send({ clientBatchId: updBatchId, baseRevision: revAfterCreate, ops: [updOp] });
        expect(initUpd.status).toBe(200);
        expect(initUpd.body.data.appliedObjects[0].version).toBe(2);
        const revAfterUpd = initUpd.body.data.documentRevision as number;

        // Editor updates v2 -> v3
        const edUpd = await agentEditor
          .post(`/api/workspaces/${privateWsId}/documents/${privateDocId}/ops`)
          .send({
            clientBatchId: crypto.randomUUID(),
            baseRevision: revAfterUpd,
            ops: [{ kind: 'UPDATE', objectId: itemId, baseVersion: 2, patch: { x: 555 } }],
          });
        expect(edUpd.status).toBe(200);
        expect(edUpd.body.data.appliedObjects[0].version).toBe(3);
        const revAfterEditor = edUpd.body.data.documentRevision as number;

        // Expire owner's UPDATE receipt and retry with same clientBatchId -> VERSION_CONFLICT, NOT replay!
        await db.$executeRaw`
          UPDATE "public"."canvas_op_batches"
          SET "expires_at" = (NOW() AT TIME ZONE 'UTC') - interval '5 minutes'
          WHERE "document_id" = ${privateDocId}::uuid
            AND "actor_id" = ${ownerId}::uuid
            AND "client_batch_id" = ${updBatchId}::uuid
        `;
        const expiredUpdRetry = await agentOwner
          .post(`/api/workspaces/${privateWsId}/documents/${privateDocId}/ops`)
          .send({ clientBatchId: updBatchId, baseRevision: revAfterCreate, ops: [updOp] });
        expect(expiredUpdRetry.status).toBe(200);
        expect(expiredUpdRetry.body.data.replayed).toBe(false);
        expect(expiredUpdRetry.body.data.rejected).toHaveLength(1);
        expect(expiredUpdRetry.body.data.rejected[0].reason).toBe('VERSION_CONFLICT');
        expect(expiredUpdRetry.body.data.rejected[0].serverObject.version).toBe(3);
        expect(expiredUpdRetry.body.data.rejected[0].serverObject.x).toBe(555);
        expect(expiredUpdRetry.body.data.documentRevision).toBe(revAfterEditor);

        // Case D: Expired DELETE after version bump -> VERSION_CONFLICT (never quietly adopted!)
        const delBatchId = crypto.randomUUID();
        const delOp = { kind: 'DELETE' as const, objectId: itemId, baseVersion: 3 };
        const initDel = await agentOwner
          .post(`/api/workspaces/${privateWsId}/documents/${privateDocId}/ops`)
          .send({ clientBatchId: delBatchId, baseRevision: revAfterEditor, ops: [delOp] });
        expect(initDel.status).toBe(200);
        expect(initDel.body.data.appliedObjects[0].version).toBe(4);
        const revAfterDel = initDel.body.data.documentRevision as number;

        // Editor restores v4 -> v5
        const edRestore = await agentEditor
          .post(`/api/workspaces/${privateWsId}/documents/${privateDocId}/ops`)
          .send({
            clientBatchId: crypto.randomUUID(),
            baseRevision: revAfterDel,
            ops: [{ kind: 'RESTORE', objectId: itemId, baseVersion: 4 }],
          });
        expect(edRestore.status).toBe(200);
        expect(edRestore.body.data.appliedObjects[0].version).toBe(5);
        const revAfterRestore = edRestore.body.data.documentRevision as number;

        // Expire DELETE receipt -> retry with baseVersion=3 MUST return VERSION_CONFLICT!
        await db.$executeRaw`
          UPDATE "public"."canvas_op_batches"
          SET "expires_at" = (NOW() AT TIME ZONE 'UTC') - interval '5 minutes'
          WHERE "document_id" = ${privateDocId}::uuid
            AND "actor_id" = ${ownerId}::uuid
            AND "client_batch_id" = ${delBatchId}::uuid
        `;
        const expiredDelRetry = await agentOwner
          .post(`/api/workspaces/${privateWsId}/documents/${privateDocId}/ops`)
          .send({ clientBatchId: delBatchId, baseRevision: revAfterEditor, ops: [delOp] });
        expect(expiredDelRetry.status).toBe(200);
        expect(expiredDelRetry.body.data.replayed).toBe(false);
        expect(expiredDelRetry.body.data.rejected[0].reason).toBe('VERSION_CONFLICT');
        expect(expiredDelRetry.body.data.rejected[0].serverObject.version).toBe(5);
        expect(expiredDelRetry.body.data.rejected[0].serverObject.deletedAt).toBeNull();
        expect(expiredDelRetry.body.data.documentRevision).toBe(revAfterRestore);

        // Case E: Ensure cleanup leaves unexpired rows alone & skips rows locked FOR UPDATE (SKIP LOCKED).
        const lockedBatchId = crypto.randomUUID();
        const batchRows: Array<{ id: string; expired: boolean }> = [];
        for (let i = 0; i < 55; i += 1) {
          batchRows.push({
            id: i === 0 ? lockedBatchId : crypto.randomUUID(),
            expired: true,
          });
        }
        batchRows.push({ id: crypto.randomUUID(), expired: false });
        batchRows.push({ id: crypto.randomUUID(), expired: false });

        for (const r of batchRows) {
          if (r.expired) {
            await db.$executeRaw`
              INSERT INTO "public"."canvas_op_batches"
                ("document_id", "actor_id", "client_batch_id", "request_hash", "document_revision", "accepted_count", "response_json", "expires_at")
              VALUES
                (${privateDocId}::uuid, ${ownerId}::uuid, ${r.id}::uuid, ${'a'.repeat(64)},
                 0, 0, '{"compact":true,"clientBatchId":"x","documentRevision":0,"appliedObjectIds":[],"rejected":[]}'::jsonb,
                 (NOW() AT TIME ZONE 'UTC') - interval '2 hours')
            `;
          } else {
            await db.$executeRaw`
              INSERT INTO "public"."canvas_op_batches"
                ("document_id", "actor_id", "client_batch_id", "request_hash", "document_revision", "accepted_count", "response_json", "expires_at")
              VALUES
                (${privateDocId}::uuid, ${ownerId}::uuid, ${r.id}::uuid, ${'a'.repeat(64)},
                 0, 0, '{"compact":true,"clientBatchId":"x","documentRevision":0,"appliedObjectIds":[],"rejected":[]}'::jsonb,
                 (NOW() AT TIME ZONE 'UTC') + interval '2 hours')
            `;
          }
        }

        const locker = directPgClient();
        await locker.connect();
        await locker.query('BEGIN');
        await locker.query(
          `SELECT 1 FROM "public"."canvas_op_batches"
           WHERE "document_id" = $1::uuid AND "actor_id" = $2::uuid AND "client_batch_id" = $3::uuid
           FOR UPDATE`,
          [privateDocId, ownerId, lockedBatchId],
        );

        const deletedFirstPass = await runBoundedExpiredReceiptCleanup();
        expect(deletedFirstPass).toBe(50);

        const lockedStillPresent = await db.canvasOpBatch.count({
          where: { documentId: privateDocId, actorId: ownerId, clientBatchId: lockedBatchId },
        });
        expect(lockedStillPresent).toBe(1);

        await locker.query('ROLLBACK');
        await locker.end();

        const deletedSecondPass = await runBoundedExpiredReceiptCleanup();
        expect(deletedSecondPass).toBe(5);

        const remainingExpired = await db.$queryRaw<Array<{ n: number }>>`
          SELECT count(*)::int AS n
          FROM "public"."canvas_op_batches"
          WHERE "document_id" = ${privateDocId}::uuid AND "expires_at" <= (NOW() AT TIME ZONE 'UTC')
        `;
        const remainingLive = await db.canvasOpBatch.count({
          where: {
            documentId: privateDocId,
            clientBatchId: { in: batchRows.filter((b) => !b.expired).map((b) => b.id) },
          },
        });
        expect(remainingExpired[0]?.n).toBe(0);
        expect(remainingLive).toBe(2);

        console.log(
          '[7C4-EVIDENCE] expiry_and_cleanup',
          JSON.stringify({
            concurrentExpiredCreateFlags: expFlags,
            refreshedTtlHours: Number(refreshedReceipt[0]?.ttl_hours),
            idConflictReason: idConflictRes.body.data.rejected[0].reason,
            expiredUpdateReason: expiredUpdRetry.body.data.rejected[0].reason,
            expiredUpdateServerVersion: expiredUpdRetry.body.data.rejected[0].serverObject.version,
            expiredDeleteReason: expiredDelRetry.body.data.rejected[0].reason,
            expiredDeleteServerVersion: expiredDelRetry.body.data.rejected[0].serverObject.version,
            skipLockedPass1Deleted: deletedFirstPass,
            lockedRowSkipped: lockedStillPresent === 1,
            skipLockedPass2Deleted: deletedSecondPass,
            remainingExpired: remainingExpired[0]?.n,
            remainingLive,
          }),
        );
      },
      150_000,
    );

    it(
      'stores compact receipts above 600 KB, hydrates replays from current DB, emits BATCH_TOO_LARGE / DOCUMENT_UPDATED / VERSION_RESTORED, and reads CTE snapshots via pooled Neon',
      async () => {
        const db = getPrismaClient();
        const sEditor = connectSocket(editorCookie);
        await waitForConnect(sEditor);
        expect((await emitJoin(sEditor, { workspaceId: privateWsId, documentId: privateDocId })).ok).toBe(true);

        const docBefore = await db.canvasDocument.findUniqueOrThrow({ where: { id: privateDocId } });

        // 85 TEXT objects with 3,900 'é' (2 UTF-8 bytes each = 7,800 B/obj -> ~663 KB response, ~680 KB body < 1 MB limit)
        const bigBatchId = crypto.randomUUID();
        const bigText = 'é'.repeat(3900);
        const bigOps = Array.from({ length: 85 }, (_, idx) => ({
          kind: 'CREATE' as const,
          object: {
            id: crypto.randomUUID(),
            documentId: privateDocId,
            type: 'TEXT' as const,
            x: idx * 10,
            y: 0,
            width: 120,
            height: 40,
            rotation: 0,
            zIndex: 100 + idx,
            props: { text: bigText, fill: '#111837', fontSize: 16 },
            version: 1,
            deletedAt: null,
          },
        }));

        const batchTooLargeEv = waitForEvent<CanvasSyncRequiredPayload>(
          sEditor,
          'canvas:sync_required',
          (p) => p.documentId === privateDocId && p.reason === 'BATCH_TOO_LARGE',
        );
        batchTooLargeEv.catch(() => {});

        const t0 = Date.now();
        const bigRes = await agentOwner
          .post(`/api/workspaces/${privateWsId}/documents/${privateDocId}/ops`)
          .send({ clientBatchId: bigBatchId, baseRevision: docBefore.revision, ops: bigOps });
        const bigBatchElapsedMs = Date.now() - t0;
        expect(bigRes.status).toBe(200);
        expect(bigRes.body.data.appliedObjects).toHaveLength(85);
        expect(bigRes.body.data.replayed).toBe(false);

        const btl = await batchTooLargeEv;
        expect(btl.serverRevision).toBe(bigRes.body.data.documentRevision);

        const storedReceipt = await db.$queryRaw<
          Array<{ is_compact: boolean | null; bytes: number }>
        >`
          SELECT ("response_json"->>'compact')::boolean AS is_compact,
                 octet_length("response_json"::text) AS bytes
          FROM "public"."canvas_op_batches"
          WHERE "document_id" = ${privateDocId}::uuid
            AND "actor_id" = ${ownerId}::uuid
            AND "client_batch_id" = ${bigBatchId}::uuid
        `;
        expect(storedReceipt[0]?.is_compact).toBe(true);
        expect(Number(storedReceipt[0]?.bytes)).toBeLessThanOrEqual(600_000);

        const replayCompact = await agentOwner
          .post(`/api/workspaces/${privateWsId}/documents/${privateDocId}/ops`)
          .send({ clientBatchId: bigBatchId, baseRevision: docBefore.revision, ops: bigOps });
        expect(replayCompact.status).toBe(200);
        expect(replayCompact.body.data.replayed).toBe(true);
        expect(replayCompact.body.data.receiptHydratedFromCurrent).toBe(true);
        expect(replayCompact.body.data.appliedObjects).toHaveLength(85);

        // DOCUMENT_UPDATED on metadata PATCH (revision unchanged)
        const docUpdatedEv = waitForEvent<CanvasSyncRequiredPayload>(
          sEditor,
          'canvas:sync_required',
          (p) => p.documentId === privateDocId && p.reason === 'DOCUMENT_UPDATED',
        );
        const patchMeta = await agentOwner
          .patch(`/api/workspaces/${privateWsId}/documents/${privateDocId}`)
          .send({ title: 'P7C Renamed', gridEnabled: false });
        expect(patchMeta.status).toBe(200);
        const docUpdatedPayload = await docUpdatedEv;
        expect(docUpdatedPayload.serverRevision).toBe(bigRes.body.data.documentRevision);

        // Manual version + restore emits VERSION_RESTORED
        const snapVer = await agentOwner
          .post(`/api/workspaces/${privateWsId}/documents/${privateDocId}/versions`)
          .send({ label: 'Before Restore' });
        expect(snapVer.status).toBe(201);
        const versionId = snapVer.body.data.version.id as string;

        // Flip gridEnabled so restore is guaranteed non-noOp
        await agentOwner
          .patch(`/api/workspaces/${privateWsId}/documents/${privateDocId}`)
          .send({ gridEnabled: true });

        const restoredEv = waitForEvent<CanvasSyncRequiredPayload>(
          sEditor,
          'canvas:sync_required',
          (p) => p.documentId === privateDocId && p.reason === 'VERSION_RESTORED',
        );
        const restoreRes = await agentOwner
          .post(`/api/workspaces/${privateWsId}/documents/${privateDocId}/versions/${versionId}/restore`)
          .send({ expectedRevision: bigRes.body.data.documentRevision });
        expect(restoreRes.status).toBe(200);
        expect((await restoredEv).serverRevision).toBe(restoreRes.body.data.document.revision);

        // Single-SQL CTE MVCC snapshot on pooled Neon connection (authenticated + signed-out PUBLIC + delta)
        const authSnap = await getDocumentSnapshot(privateWsId, privateDocId, ownerId);
        expect(authSnap.document.title).toBe('P7C Renamed');
        expect(authSnap.workspace.canWrite).toBe(true);
        const pubSnap = await getDocumentSnapshot(publicWsId, publicDocId, null);
        expect(pubSnap.workspace.myRole).toBeNull();
        expect(pubSnap.workspace.canWrite).toBe(false);
        const deltaSnap = await getDocumentSnapshot(privateWsId, privateDocId, ownerId, 0);
        expect(deltaSnap.isDelta).toBe(true);
        expect(deltaSnap.objects.length).toBeGreaterThanOrEqual(85);

        console.log(
          '[7C4-EVIDENCE] compact_signals_and_cte',
          JSON.stringify({
            bigBatchElapsedMs,
            compactReceiptFlag: storedReceipt[0]?.is_compact,
            compactReceiptBytes: Number(storedReceipt[0]?.bytes),
            replayHydratedFromCurrent: replayCompact.body.data.receiptHydratedFromCurrent,
            batchTooLargeRev: btl.serverRevision,
            docUpdatedRev: docUpdatedPayload.serverRevision,
            restoredRev: restoreRes.body.data.document.revision,
            authSnapObjects: authSnap.objects.length,
            pubSnapRole: pubSnap.workspace.myRole,
            deltaSnapObjects: deltaSnap.objects.length,
          }),
        );

        sEditor.disconnect();
      },
      150_000,
    );
  },
);
