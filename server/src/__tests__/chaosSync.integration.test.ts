import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type {
  CanvasObjectDTO,
  CanvasOpsAck,
  CanvasOpsAppliedPayload,
  JoinWorkspaceAck,
} from '@synclayer/shared';
import pg from 'pg';
import { io as createClient, type Socket as ClientSocket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { disconnectDatabase, getPrismaClient } from '../config/db.js';
import { env } from '../config/env.js';
import { resetSharedCanvasOpsUserLimiter } from '../middleware/rateLimiter.js';
import {
  getDocumentSnapshot,
  resetReceiptCleanupCooldown,
  runBoundedExpiredReceiptCleanup,
} from '../services/document.service.js';
import {
  acceptInvitationByToken,
  createWorkspaceInvitation,
} from '../services/invitation.service.js';
import { createSocketServer, type TypedSocketIOServer } from '../socket/index.js';
import { setAssetStorage } from '../storage/assetStorage.js';
import { InMemoryAssetStorage } from '../storage/inMemoryAssetStorage.js';
import { createDrainTracker } from '../utils/shutdown.js';
import {
  assertAllowedTestDatabase,
  createSyntheticTestEmail,
  getSyntheticTestPassword,
  getVerifiedDirectPgConnectionString,
} from './helpers/testTargetGuard.js';

const runLive = env.isDatabaseConfigured && env.isAuthConfigured;
const ALLOWED_ORIGIN = env.allowedOrigins[0] ?? 'http://localhost:5173';

const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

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
    const timer = setTimeout(() => reject(new Error('Timed out waiting for canvas:ops ack')), 35_000);
    socket.emit('canvas:ops', payload, (ack: CanvasOpsAck) => {
      clearTimeout(timer);
      resolve(ack);
    });
  });
}

function makeRectOp(docId: string, id: string, x: number, y: number, zIndex: number) {
  return {
    kind: 'CREATE' as const,
    object: {
      id,
      documentId: docId,
      type: 'RECT' as const,
      x,
      y,
      width: 120,
      height: 80,
      rotation: 0,
      zIndex,
      props: { stroke: '#7C3AED', fill: '#EDE9FE', strokeWidth: 2 },
      version: 1,
      deletedAt: null,
    },
  };
}

describe.skipIf(!runLive)(
  'Phase 7D.5 Chaos Sync, Drain-Mid-Flight, Expired Receipt & Multi-Client Convergence (live Neon)',
  () => {
    const suffix = Date.now().toString(36);
    const createdUserIds: string[] = [];
    const createdWorkspaceIds: string[] = [];
    const openSockets: ClientSocket[] = [];
    const memStorage = new InMemoryAssetStorage();

    let guardPassed = false;
    let httpDrain = createDrainTracker();
    let socketDrain = createDrainTracker();
    let httpServer: http.Server;
    let io: TypedSocketIOServer;
    let app: ReturnType<typeof createApp>;
    let baseUrl = '';

    let ownerId = '';
    let editorAId = '';
    let editorBId = '';
    let viewerId = '';
    let ownerCookie = '';
    let editorACookie = '';
    let editorBCookie = '';
    let viewerCookie = '';

    const apiAs = (cookie: string) => ({
      post: (url: string) => request(app).post(url).set('Cookie', cookie),
      patch: (url: string) => request(app).patch(url).set('Cookie', cookie),
      delete: (url: string) => request(app).delete(url).set('Cookie', cookie),
    });

    let wsId = '';
    let docId = '';

    function connectSocket(cookieHeader: string, targetBaseUrl = baseUrl): ClientSocket {
      const sock = createClient(targetBaseUrl, {
        transports: ['websocket'],
        reconnection: false,
        extraHeaders: {
          Origin: ALLOWED_ORIGIN,
          ...(cookieHeader ? { Cookie: cookieHeader } : {}),
        },
      });
      openSockets.push(sock);
      return sock;
    }

    async function startServerInstance() {
      httpDrain = createDrainTracker();
      socketDrain = createDrainTracker();
      // Register Express BEFORE Socket.IO attaches so Engine.IO intercepts /socket.io/* polling.
      let getConnectedClients = () => 0;
      app = createApp(() => getConnectedClients(), httpDrain);
      httpServer = http.createServer(app);
      io = createSocketServer(httpServer, {
        drain: socketDrain,
        sessionRecheckIntervalMs: 60_000,
      });
      getConnectedClients = () => io.engine.clientsCount;
      await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
      baseUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
    }

    async function stopServerInstance() {
      for (const s of openSockets.splice(0, openSockets.length)) {
        s.disconnect();
      }
      if (io) await new Promise<void>((r) => io.close(() => r()));
      if (httpServer?.listening) await new Promise<void>((r) => httpServer.close(() => r()));
    }

    beforeAll(async () => {
      assertAllowedTestDatabase();
      guardPassed = true;
      setAssetStorage(memStorage);
      resetReceiptCleanupCooldown();
      resetSharedCanvasOpsUserLimiter();

      await startServerInstance();

      const password = getSyntheticTestPassword('primary');
      const reg = async (label: string) => {
        const email = createSyntheticTestEmail(`chaos-${label}`);
        const name = `Chaos ${label}`;
        const res = await request(app).post('/api/auth/register').send({
          name,
          email,
          password,
        });
        expect(res.status).toBe(201);
        const id = res.body.data.user.id as string;
        createdUserIds.push(id);
        return { id, email, name, cookie: extractCookieHeader(res.headers['set-cookie']) };
      };

      const owner = await reg('owner');
      const editorA = await reg('editor-a');
      const editorB = await reg('editor-b');
      const viewer = await reg('viewer');

      ownerId = owner.id;
      editorAId = editorA.id;
      editorBId = editorB.id;
      viewerId = viewer.id;
      ownerCookie = owner.cookie;
      editorACookie = editorA.cookie;
      editorBCookie = editorB.cookie;
      viewerCookie = viewer.cookie;

      const wsName = `Chaos Lab ${suffix}`;
      const wsRes = await apiAs(ownerCookie)
        .post('/api/workspaces')
        .send({ name: wsName, visibility: 'PRIVATE' });
      expect(wsRes.status).toBe(201);
      wsId = wsRes.body.data.workspace.id;
      docId = wsRes.body.data.workspace.primaryDocumentId;
      createdWorkspaceIds.push(wsId);

      // Invite collaborators via service helper to avoid touching production inviteRateLimiter.
      const addMember = async (
        user: { id: string; email: string; name: string },
        role: 'EDITOR' | 'VIEWER',
      ) => {
        const inv = await createWorkspaceInvitation(wsId, wsName, ownerId, false, {
          role,
          maxUses: 1,
          expiresInHours: 24,
        });
        await acceptInvitationByToken(inv.rawToken, {
          id: user.id,
          email: user.email,
          name: user.name,
        });
      };
      await addMember(editorA, 'EDITOR');
      await addMember(editorB, 'EDITOR');
      await addMember(viewer, 'VIEWER');
    }, 90_000);

    afterAll(async () => {
      await stopServerInstance();
      setAssetStorage(undefined);
      memStorage.clear();
      resetReceiptCleanupCooldown();
      resetSharedCanvasOpsUserLimiter();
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
      'survives dropped ack with same-batch retry, zero duplicates, and single revision bump',
      async () => {
        const sock = connectSocket(ownerCookie);
        await waitForConnect(sock);
        const join = await emitJoin(sock, { workspaceId: wsId, documentId: docId });
        expect(join.ok).toBe(true);

        const batchId = crypto.randomUUID();
        const objId = crypto.randomUUID();
        const payload = {
          documentId: docId,
          clientBatchId: batchId,
          baseRevision: 0,
          ops: [makeRectOp(docId, objId, 40, 60, 1)],
        };

        // Simulate client dropping the ack callback on the floor while server commits to Neon.
        await new Promise<void>((resolve) => {
          sock.emit('canvas:ops', payload, () => {
            // Intentionally discard ack!
          });
          setTimeout(resolve, 2_500);
        });

        // Wait until DB definitely reflects the commit, then retry identical clientBatchId.
        let committedBeforeRetry = false;
        for (let i = 0; i < 15; i += 1) {
          const snap = await getDocumentSnapshot(wsId, docId, ownerId);
          if (snap.objects.some((o) => o.id === objId)) {
            committedBeforeRetry = true;
            expect(snap.document.revision).toBe(1);
            break;
          }
          await new Promise((r) => setTimeout(r, 400));
        }
        expect(committedBeforeRetry).toBe(true);

        const retryAck = await emitCanvasOps(sock, payload);
        expect(retryAck.ok).toBe(true);
        if (retryAck.ok) {
          expect(retryAck.data.replayed).toBe(true);
          expect(retryAck.data.documentRevision).toBe(1);
          expect(retryAck.data.appliedObjects.map((o) => o.id)).toEqual([objId]);
        }

        const afterSnap = await getDocumentSnapshot(wsId, docId, ownerId);
        expect(afterSnap.document.revision).toBe(1);
        expect(afterSnap.objects.filter((o) => o.id === objId)).toHaveLength(1);
        sock.disconnect();
      },
      90_000,
    );

    it(
      'completes an in-flight batch during drain, rejects new Socket/HTTP writes with SERVER_DRAINING, and commits queued batch cleanly on restarted instance',
      async () => {
        const sock = connectSocket(ownerCookie);
        await waitForConnect(sock);
        expect((await emitJoin(sock, { workspaceId: wsId, documentId: docId })).ok).toBe(true);

        const snapBefore = await getDocumentSnapshot(wsId, docId, ownerId);
        const batch1Id = crypto.randomUUID();
        const obj1Id = crypto.randomUUID();
        const batch2Id = crypto.randomUUID();
        const obj2Id = crypto.randomUUID();

        // Dispatch batch #1 to Neon, then flip drain mode synchronously on the next tick
        // while batch #1 is in flight (server still admits #1 and rejects #2 and HTTP #3).
        const batch1Promise = emitCanvasOps(sock, {
          documentId: docId,
          clientBatchId: batch1Id,
          baseRevision: snapBefore.document.revision,
          ops: [makeRectOp(docId, obj1Id, 160, 80, 2)],
        });

        await new Promise((r) => setTimeout(r, 50));
        httpDrain.beginDrain();
        socketDrain.beginDrain();

        const batch2Payload = {
          documentId: docId,
          clientBatchId: batch2Id,
          baseRevision: snapBefore.document.revision,
          ops: [makeRectOp(docId, obj2Id, 320, 80, 3)],
        };
        const [batch2Ack, httpRes] = await Promise.all([
          emitCanvasOps(sock, batch2Payload),
          apiAs(editorACookie)
            .post(`/api/workspaces/${wsId}/documents/${docId}/ops`)
            .send({
              clientBatchId: crypto.randomUUID(),
              baseRevision: snapBefore.document.revision,
              ops: [makeRectOp(docId, crypto.randomUUID(), 480, 80, 4)],
            }),
        ]);

        const batch1Ack = await batch1Promise;
        expect(batch1Ack.ok).toBe(true);
        expect(batch2Ack).toMatchObject({ ok: false, error: 'SERVER_DRAINING', retryable: true });
        expect(httpRes.status).toBe(503);
        expect(httpRes.body.error.code).toBe('SERVER_DRAINING');

        // Restart server instance cleanly and retry the exact rejected batch2Id + payload.
        await stopServerInstance();
        await startServerInstance();

        const sockAfterRestart = connectSocket(ownerCookie);
        await waitForConnect(sockAfterRestart);
        expect((await emitJoin(sockAfterRestart, { workspaceId: wsId, documentId: docId })).ok).toBe(true);

        const retryBatch2 = await emitCanvasOps(sockAfterRestart, batch2Payload);
        expect(retryBatch2.ok).toBe(true);
        if (retryBatch2.ok) {
          expect(retryBatch2.data.replayed).toBe(false);
          expect(retryBatch2.data.appliedObjects.map((o) => o.id)).toEqual([obj2Id]);
        }

        const snapAfter = await getDocumentSnapshot(wsId, docId, ownerId);
        expect(snapAfter.objects.some((o) => o.id === obj1Id)).toBe(true);
        expect(snapAfter.objects.some((o) => o.id === obj2Id)).toBe(true);
        sockAfterRestart.disconnect();
      },
      120_000,
    );

    it(
      'never replays expired receipts after concurrent updates and cleans them safely',
      async () => {
        const snap0 = await getDocumentSnapshot(wsId, docId, ownerId);
        const objId = crypto.randomUUID();
        const delBatchId = crypto.randomUUID();

        // Create target object.
        const created = await apiAs(ownerCookie)
          .post(`/api/workspaces/${wsId}/documents/${docId}/ops`)
          .send({
            clientBatchId: crypto.randomUUID(),
            baseRevision: snap0.document.revision,
            ops: [makeRectOp(docId, objId, 10, 20, 5)],
          });
        expect(created.status).toBe(200);

        // Commit DELETE receipt at baseVersion 1.
        const deleted = await apiAs(ownerCookie)
          .post(`/api/workspaces/${wsId}/documents/${docId}/ops`)
          .send({
            clientBatchId: delBatchId,
            baseRevision: created.body.data.documentRevision,
            ops: [{ kind: 'DELETE', objectId: objId, baseVersion: 1 }],
          });
        expect(deleted.status).toBe(200);

        // Restore object to version 3 via Editor so retrying DELETE v1 would conflict.
        const restored = await apiAs(editorACookie)
          .post(`/api/workspaces/${wsId}/documents/${docId}/ops`)
          .send({
            clientBatchId: crypto.randomUUID(),
            baseRevision: deleted.body.data.documentRevision,
            ops: [{ kind: 'RESTORE', objectId: objId, baseVersion: 2 }],
          });
        expect(restored.status).toBe(200);
        expect(restored.body.data.appliedObjects[0].version).toBe(3);

        // Force expires_at into the past via verified direct PG connection.
        const client = new pg.Client({ connectionString: getVerifiedDirectPgConnectionString() });
        await client.connect();
        try {
          await client.query(
            `UPDATE "public"."canvas_op_batches"
             SET "expires_at" = (NOW() AT TIME ZONE 'UTC') - interval '2 hours'
             WHERE "document_id" = $1::uuid AND "client_batch_id" = $2::uuid`,
            [docId, delBatchId],
          );
        } finally {
          await client.end();
        }

        // Retrying expired receipt BEFORE cleanup MUST NOT replay or overwrite version 3!
        const retryExpired = await apiAs(ownerCookie)
          .post(`/api/workspaces/${wsId}/documents/${docId}/ops`)
          .send({
            clientBatchId: delBatchId,
            baseRevision: created.body.data.documentRevision,
            ops: [{ kind: 'DELETE', objectId: objId, baseVersion: 1 }],
          });
        expect(retryExpired.status).toBe(200);
        expect(retryExpired.body.data.replayed).toBe(false);
        expect(retryExpired.body.data.rejected).toHaveLength(1);
        expect(retryExpired.body.data.rejected[0].reason).toBe('VERSION_CONFLICT');
        expect(retryExpired.body.data.rejected[0].serverObject.version).toBe(3);
        expect(retryExpired.body.data.rejected[0].serverObject.deletedAt).toBeNull();

        // Confirm bounded cleanup handles a freshly expired row cleanly.
        const client2 = new pg.Client({ connectionString: getVerifiedDirectPgConnectionString() });
        await client2.connect();
        try {
          await client2.query(
            `UPDATE "public"."canvas_op_batches"
             SET "expires_at" = (NOW() AT TIME ZONE 'UTC') - interval '1 hour'
             WHERE "document_id" = $1::uuid AND "client_batch_id" = $2::uuid`,
            [docId, delBatchId],
          );
        } finally {
          await client2.end();
        }
        const cleaned = await runBoundedExpiredReceiptCleanup();
        expect(cleaned).toBeGreaterThanOrEqual(1);
      },
      120_000,
    );

    it(
      'converges identically across three concurrent writers while rejecting viewer writes',
      async () => {
        const sockOwner = connectSocket(ownerCookie);
        const sockA = connectSocket(editorACookie);
        const sockB = connectSocket(editorBCookie);
        const sockViewer = connectSocket(viewerCookie);
        await Promise.all([
          waitForConnect(sockOwner),
          waitForConnect(sockA),
          waitForConnect(sockB),
          waitForConnect(sockViewer),
        ]);
        await Promise.all([
          emitJoin(sockOwner, { workspaceId: wsId, documentId: docId }),
          emitJoin(sockA, { workspaceId: wsId, documentId: docId }),
          emitJoin(sockB, { workspaceId: wsId, documentId: docId }),
          emitJoin(sockViewer, { workspaceId: wsId, documentId: docId }),
        ]);

        const startSnap = await getDocumentSnapshot(wsId, docId, ownerId);
        const baseRev = startSnap.document.revision;

        // Track broadcasted revisions received by viewer to verify real-time fan-out.
        const viewerBroadcastRevs = new Set<number>();
        const onApplied = (payload: CanvasOpsAppliedPayload) => {
          viewerBroadcastRevs.add(payload.revision);
        };
        sockViewer.on('canvas:ops_applied', onApplied);

        const sharedObjId = crypto.randomUUID();
        const seedAck = await emitCanvasOps(sockOwner, {
          documentId: docId,
          clientBatchId: crypto.randomUUID(),
          baseRevision: baseRev,
          ops: [makeRectOp(docId, sharedObjId, 50, 50, 10)],
        });
        expect(seedAck.ok).toBe(true);
        const seededRev = seedAck.ok ? seedAck.data.documentRevision : baseRev + 1;

        const ownObjOwner = crypto.randomUUID();
        const ownObjA = crypto.randomUUID();
        const ownObjB = crypto.randomUUID();

        // Three writers simultaneously create distinct objects AND race updating sharedObjId at v1.
        const [ackOwner, ackA, ackB, ackViewer] = await Promise.all([
          emitCanvasOps(sockOwner, {
            documentId: docId,
            clientBatchId: crypto.randomUUID(),
            baseRevision: seededRev,
            ops: [
              makeRectOp(docId, ownObjOwner, 100, 200, 11),
              { kind: 'UPDATE', objectId: sharedObjId, baseVersion: 1, patch: { x: 111 } },
            ],
          }),
          emitCanvasOps(sockA, {
            documentId: docId,
            clientBatchId: crypto.randomUUID(),
            baseRevision: seededRev,
            ops: [
              makeRectOp(docId, ownObjA, 250, 200, 12),
              { kind: 'UPDATE', objectId: sharedObjId, baseVersion: 1, patch: { x: 222 } },
            ],
          }),
          emitCanvasOps(sockB, {
            documentId: docId,
            clientBatchId: crypto.randomUUID(),
            baseRevision: seededRev,
            ops: [
              makeRectOp(docId, ownObjB, 400, 200, 13),
              { kind: 'UPDATE', objectId: sharedObjId, baseVersion: 1, patch: { x: 333 } },
            ],
          }),
          emitCanvasOps(sockViewer, {
            documentId: docId,
            clientBatchId: crypto.randomUUID(),
            baseRevision: seededRev,
            ops: [makeRectOp(docId, crypto.randomUUID(), 999, 999, 14)],
          }),
        ]);

        expect(ackOwner.ok && ackA.ok && ackB.ok).toBe(true);
        expect(ackViewer).toMatchObject({ ok: false, error: 'FORBIDDEN' });

        // Exactly ONE writer won the sharedObjId v1->v2 update; the other two received VERSION_CONFLICT.
        const okAcks = [ackOwner, ackA, ackB].filter((a): a is Extract<CanvasOpsAck, { ok: true }> => a.ok);
        const conflictCount = okAcks.reduce(
          (sum, a) => sum + a.data.rejected.filter((r) => r.reason === 'VERSION_CONFLICT').length,
          0,
        );
        expect(conflictCount).toBe(2);

        // Wait briefly for viewer broadcasts to arrive and verify identical canonical state for all users.
        await new Promise((r) => setTimeout(r, 800));
        sockViewer.off('canvas:ops_applied', onApplied);

        const [snapOwner, snapA, snapB, snapViewer] = await Promise.all([
          getDocumentSnapshot(wsId, docId, ownerId),
          getDocumentSnapshot(wsId, docId, editorAId),
          getDocumentSnapshot(wsId, docId, editorBId),
          getDocumentSnapshot(wsId, docId, viewerId),
        ]);

        const normalize = (objs: CanvasObjectDTO[]) =>
          objs
            .map((o) => `${o.id}:v${o.version}:x${o.x}`)
            .sort();

        expect(snapOwner.document.revision).toBe(seededRev + 3);
        expect(snapA.document.revision).toBe(snapOwner.document.revision);
        expect(snapB.document.revision).toBe(snapOwner.document.revision);
        expect(snapViewer.document.revision).toBe(snapOwner.document.revision);
        expect(normalize(snapA.objects)).toEqual(normalize(snapOwner.objects));
        expect(normalize(snapB.objects)).toEqual(normalize(snapOwner.objects));
        expect(normalize(snapViewer.objects)).toEqual(normalize(snapOwner.objects));

        const sharedFinal = snapOwner.objects.find((o) => o.id === sharedObjId)!;
        expect(sharedFinal.version).toBe(2);
        expect([111, 222, 333]).toContain(sharedFinal.x);
        expect(viewerBroadcastRevs.has(seededRev + 3)).toBe(true);

        sockOwner.disconnect();
        sockA.disconnect();
        sockB.disconnect();
        sockViewer.disconnect();
      },
      120_000,
    );

    it(
      'absorbs repeated mixed-operation lock contention (ops, versions, metadata, asset delete, role changes) with zero deadlocks',
      async () => {
        // Upload an unreferenced asset so deleteWorkspaceAsset contends with workspace FOR SHARE.
        const upload = await apiAs(ownerCookie)
          .post(`/api/workspaces/${wsId}/assets`)
          .attach('file', TINY_PNG, { filename: 'stress.png', contentType: 'image/png' });
        expect(upload.status).toBe(201);
        const assetId = upload.body.data.asset.id as string;

        const baseSnap = await getDocumentSnapshot(wsId, docId, ownerId);
        let curRev = baseSnap.document.revision;

        // 3 concurrent rounds exercising workspaces -> canvas_documents -> workspace_assets DAG.
        for (let round = 0; round < 3; round += 1) {
          const opsA = makeRectOp(docId, crypto.randomUUID(), 20 + round * 30, 300, 20 + round * 2);
          const opsB = makeRectOp(docId, crypto.randomUUID(), 20 + round * 30, 360, 21 + round * 2);
          const results = await Promise.all([
            apiAs(ownerCookie).post(`/api/workspaces/${wsId}/documents/${docId}/ops`).send({
              clientBatchId: crypto.randomUUID(),
              baseRevision: curRev,
              ops: [opsA],
            }),
            apiAs(editorACookie).post(`/api/workspaces/${wsId}/documents/${docId}/ops`).send({
              clientBatchId: crypto.randomUUID(),
              baseRevision: curRev,
              ops: [opsB],
            }),
            apiAs(ownerCookie).patch(`/api/workspaces/${wsId}`).send({
              name: `Chaos Lab ${suffix} r${round}`,
            }),
            apiAs(editorBCookie).post(`/api/workspaces/${wsId}/documents/${docId}/versions`).send({
              label: `Stress r${round}`,
            }),
            apiAs(ownerCookie).patch(`/api/workspaces/${wsId}/members/${editorBId}`).send({
              role: 'EDITOR',
            }),
            round === 1
              ? apiAs(ownerCookie).delete(`/api/workspaces/${wsId}/assets/${assetId}`)
              : Promise.resolve({ status: 200, body: {} }),
          ]);

          for (const res of results) {
            expect(res.status).toBeLessThan(500);
          }
          expect([200]).toContain(results[0].status);
          expect([200]).toContain(results[1].status);
          expect([200]).toContain(results[2].status);
          expect([201]).toContain(results[3].status);
          expect([200]).toContain(results[4].status);
          if (round === 1) {
            expect([200, 409]).toContain(results[5].status);
          }
          curRev = (await getDocumentSnapshot(wsId, docId, ownerId)).document.revision;
        }
      },
      120_000,
    );
  },
);
