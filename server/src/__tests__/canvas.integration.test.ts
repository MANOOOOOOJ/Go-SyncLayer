import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { disconnectDatabase, getPrismaClient } from '../config/db.js';
import { env } from '../config/env.js';
import { ACCESS_COOKIE_NAME } from '../utils/cookies.js';
import {
  assertAllowedTestDatabase,
  createSyntheticTestEmail,
  getSyntheticTestPassword,
} from './helpers/testTargetGuard.js';

const hasLiveDb = env.isDatabaseConfigured && env.isAuthConfigured;
const describeDb = hasLiveDb ? describe : describe.skip;

function cookieVal(setCookies: string[] | undefined, name: string): string | null {
  for (const h of setCookies || []) {
    if (h.startsWith(`${name}=`)) return h.split(';')[0]!.slice(name.length + 1);
  }
  return null;
}

describeDb('Phase 6A Canvas Document & Transactional Ops API (real PostgreSQL)', () => {
  const app = createApp();
  const createdEmails: string[] = [];
  const createdWorkspaceIds: string[] = [];
  let guardPassed = false;

  async function createUser(label: string) {
    const email = createSyntheticTestEmail(`p6-${label}`);
    createdEmails.push(email);
    const res = await request(app)
      .post('/api/auth/register')
      .send({ name: `P6 ${label}`, email, password: getSyntheticTestPassword('primary') });
    expect(res.status).toBe(201);
    const access = cookieVal(res.headers['set-cookie'] as unknown as string[], ACCESS_COOKIE_NAME)!;
    return { id: res.body.data.user.id as string, email, access };
  }

  async function createWorkspace(
    access: string,
    name: string,
    visibility: 'PRIVATE' | 'TEAM' | 'PUBLIC',
    templateKey?: string,
  ) {
    const res = await request(app)
      .post('/api/workspaces')
      .set('Cookie', `${ACCESS_COOKIE_NAME}=${access}`)
      .send({ name, visibility, ...(templateKey ? { templateKey } : {}) });
    expect(res.status).toBe(201);
    const ws = res.body.data.workspace;
    createdWorkspaceIds.push(ws.id as string);
    return {
      workspaceId: ws.id as string,
      documentId: ws.primaryDocumentId as string,
    };
  }

  beforeAll(() => {
    assertAllowedTestDatabase();
    guardPassed = true;
  });

  afterAll(async () => {
    if (!guardPassed) return;
    const db = getPrismaClient();
    if (createdWorkspaceIds.length > 0) {
      await db.workspace.deleteMany({ where: { id: { in: createdWorkspaceIds } } });
    }
    if (createdEmails.length > 0) {
      await db.user.deleteMany({ where: { email: { in: createdEmails } } });
    }
    await disconnectDatabase();
  });

  it(
    'enforces RBAC, PUBLIC read-only, archive locks, IDOR guards, type<->props validation, retry idempotency, conflict consistency, concurrency serialization, and tombstone delta sync',
    async () => {
      const db = getPrismaClient();
      const owner = await createUser('owner');
      const editor = await createUser('editor');
      const viewer = await createUser('viewer');
      const outsider = await createUser('outsider');

      const wsA = await createWorkspace(owner.access, 'P6 Board A', 'PRIVATE', 'brainstorming-board');
      const wsB = await createWorkspace(outsider.access, 'P6 Board B', 'PRIVATE');
      const wsPublic = await createWorkspace(owner.access, 'P6 Public Board', 'PUBLIC');

      // Invite editor & viewer into wsA
      const edInv = await request(app)
        .post(`/api/workspaces/${wsA.workspaceId}/invitations`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
        .send({ inviteeEmail: editor.email, role: 'EDITOR' });
      expect(edInv.status).toBe(201);
      expect(
        (
          await request(app)
            .post('/api/invitations/accept')
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${editor.access}`)
            .send({ token: edInv.body.data.rawToken })
        ).status,
      ).toBe(200);

      const vwInv = await request(app)
        .post(`/api/workspaces/${wsA.workspaceId}/invitations`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
        .send({ inviteeEmail: viewer.email, role: 'VIEWER' });
      expect(vwInv.status).toBe(201);
      expect(
        (
          await request(app)
            .post('/api/invitations/accept')
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`)
            .send({ token: vwInv.body.data.rawToken })
        ).status,
      ).toBe(200);

      // 1. Snapshot read RBAC & template seed check
      const snapOwner = await request(app)
        .get(`/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`);
      expect(snapOwner.status).toBe(200);
      expect(snapOwner.body.data.objects).toHaveLength(6);
      expect(snapOwner.body.data.document.revision).toBe(0);
      expect(snapOwner.body.data.workspace.canWrite).toBe(true);
      expect(snapOwner.body.data.isDelta).toBe(false);

      const snapViewer = await request(app)
        .get(`/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`);
      expect(snapViewer.status).toBe(200);
      expect(snapViewer.body.data.workspace.canWrite).toBe(false);

      // Signed-out caller can read PUBLIC board read-only, gets 404 on PRIVATE
      const snapPublic = await request(app).get(
        `/api/workspaces/${wsPublic.workspaceId}/documents/${wsPublic.documentId}`,
      );
      expect(snapPublic.status).toBe(200);
      expect(snapPublic.body.data.workspace.myRole).toBeNull();
      expect(snapPublic.body.data.workspace.canWrite).toBe(false);

      expect(
        (
          await request(app)
            .get(`/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${outsider.access}`)
        ).status,
      ).toBe(404);

      // 2. IDOR: requesting wsB's documentId under wsA's workspaceId returns 404
      expect(
        (
          await request(app)
            .get(`/api/workspaces/${wsA.workspaceId}/documents/${wsB.documentId}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
        ).status,
      ).toBe(404);

      // 3. VIEWER cannot PATCH metadata or POST /ops
      expect(
        (
          await request(app)
            .patch(`/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`)
            .send({ title: 'Viewer Hack' })
        ).status,
      ).toBe(403);
      const rectId = crypto.randomUUID();
      const createRectOp = {
        kind: 'CREATE' as const,
        object: {
          id: rectId,
          documentId: wsA.documentId,
          type: 'RECT' as const,
          x: 100,
          y: 120,
          width: 180,
          height: 110,
          rotation: 0,
          zIndex: 20,
          props: { stroke: '#7C3AED', fill: '#EDE9FE', strokeWidth: 2, cornerRadius: 12 },
          version: 1,
          deletedAt: null,
        },
      };
      expect(
        (
          await request(app)
            .post(`/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}/ops`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`)
            .send({ clientBatchId: crypto.randomUUID(), baseRevision: 0, ops: [createRectOp] })
        ).status,
      ).toBe(403);

      // 4. Cross-type props mismatch rejected with 400 on CREATE
      expect(
        (
          await request(app)
            .post(`/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}/ops`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${editor.access}`)
            .send({
              clientBatchId: crypto.randomUUID(),
              baseRevision: 0,
              ops: [
                {
                  kind: 'CREATE',
                  object: {
                    ...createRectOp.object,
                    id: crypto.randomUUID(),
                    props: { text: 'wrong props', fill: '#111837', fontSize: 16 },
                  },
                },
              ],
            })
        ).status,
      ).toBe(400);

      // 5. Retry safety (Refinement A): CREATE commits at revision 1; replay returns cached response with no duplicate or rev bump
      const createBatchId = crypto.randomUUID();
      const createRes = await request(app)
        .post(`/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}/ops`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${editor.access}`)
        .send({ clientBatchId: createBatchId, baseRevision: 0, ops: [createRectOp] });
      expect(createRes.status).toBe(200);
      expect(createRes.body.data.documentRevision).toBe(1);
      expect(createRes.body.data.replayed).toBe(false);
      expect(createRes.body.data.appliedObjects).toHaveLength(1);
      expect(createRes.body.data.appliedObjects[0].version).toBe(1);

      const replayRes = await request(app)
        .post(`/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}/ops`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${editor.access}`)
        .send({ clientBatchId: createBatchId, baseRevision: 0, ops: [createRectOp] });
      expect(replayRes.status).toBe(200);
      expect(replayRes.body.data.replayed).toBe(true);
      expect(replayRes.body.data.documentRevision).toBe(1);

      // Retry CREATE with a NEW clientBatchId (bypasses receipt replay): still idempotent via D1 normalized equivalence, NO rev bump
      const postRestartRetry = await request(app)
        .post(`/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}/ops`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${editor.access}`)
        .send({ clientBatchId: crypto.randomUUID(), baseRevision: 0, ops: [createRectOp] });
      expect(postRestartRetry.status).toBe(200);
      expect(postRestartRetry.body.data.documentRevision).toBe(1);
      expect(postRestartRetry.body.data.appliedObjects).toHaveLength(1);
      expect(postRestartRetry.body.data.rejected).toHaveLength(0);
      expect(await db.canvasObject.count({ where: { id: rectId } })).toBe(1);

      // Cross-document CREATE with rectId into wsB is rejected as ID_CONFLICT
      const idConflictRes = await request(app)
        .post(`/api/workspaces/${wsB.workspaceId}/documents/${wsB.documentId}/ops`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${outsider.access}`)
        .send({
          clientBatchId: crypto.randomUUID(),
          baseRevision: 0,
          ops: [{ kind: 'CREATE', object: { ...createRectOp.object, documentId: wsB.documentId } }],
        });
      expect(idConflictRes.status).toBe(200);
      expect(idConflictRes.body.data.rejected[0].reason).toBe('ID_CONFLICT');
      expect(idConflictRes.body.data.documentRevision).toBe(0);

      // 6. Transaction consistency (Refinement B): all-rejected batch MUST NOT increment document revision
      const badPropsUpdate = await request(app)
        .post(`/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}/ops`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${editor.access}`)
        .send({
          clientBatchId: crypto.randomUUID(),
          baseRevision: 1,
          ops: [
            {
              kind: 'UPDATE',
              objectId: rectId,
              baseVersion: 1,
              patch: { props: { text: 'mismatch', fill: '#111837', fontSize: 18 } },
            },
          ],
        });
      expect(badPropsUpdate.status).toBe(200);
      expect(badPropsUpdate.body.data.rejected[0].reason).toBe('TYPE_MISMATCH');
      expect(badPropsUpdate.body.data.documentRevision).toBe(1);

      // Mixed batch: valid CREATE + stale UPDATE -> valid commits, stale rejected with canonical serverObject, rev bumps to 2
      const noteId = crypto.randomUUID();
      const mixedRes = await request(app)
        .post(`/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}/ops`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${editor.access}`)
        .send({
          clientBatchId: crypto.randomUUID(),
          baseRevision: 1,
          ops: [
            {
              kind: 'CREATE',
              object: {
                id: noteId,
                documentId: wsA.documentId,
                type: 'STICKY',
                x: 400,
                y: 200,
                width: 180,
                height: 150,
                rotation: 0,
                zIndex: 21,
                props: { text: 'Fresh sticky', fill: '#FCE7F3', textColor: '#111837', fontSize: 15 },
                version: 1,
                deletedAt: null,
              },
            },
            {
              kind: 'UPDATE',
              objectId: rectId,
              baseVersion: 99,
              patch: { x: 999 },
            },
          ],
        });
      expect(mixedRes.status).toBe(200);
      expect(mixedRes.body.data.documentRevision).toBe(2);
      expect(mixedRes.body.data.appliedObjects).toHaveLength(1);
      expect(mixedRes.body.data.appliedObjects[0].id).toBe(noteId);
      expect(mixedRes.body.data.rejected).toHaveLength(1);
      expect(mixedRes.body.data.rejected[0].reason).toBe('VERSION_CONFLICT');
      expect(mixedRes.body.data.rejected[0].serverObject.x).toBe(100);
      expect(mixedRes.body.data.rejected[0].serverObject.version).toBe(1);

      // 7. Concurrent updates on rectId (FOR UPDATE serialization): 1 succeeds, 1 conflicts with canonical state
      const [raceA, raceB] = await Promise.all([
        request(app)
          .post(`/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}/ops`)
          .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
          .send({
            clientBatchId: crypto.randomUUID(),
            baseRevision: 2,
            ops: [{ kind: 'UPDATE', objectId: rectId, baseVersion: 1, patch: { x: 250 } }],
          }),
        request(app)
          .post(`/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}/ops`)
          .set('Cookie', `${ACCESS_COOKIE_NAME}=${editor.access}`)
          .send({
            clientBatchId: crypto.randomUUID(),
            baseRevision: 2,
            ops: [{ kind: 'UPDATE', objectId: rectId, baseVersion: 1, patch: { x: 350 } }],
          }),
      ]);
      expect(raceA.status).toBe(200);
      expect(raceB.status).toBe(200);
      const raceWinner = raceA.body.data.appliedObjects.length === 1 ? raceA : raceB;
      const raceLoser = raceWinner === raceA ? raceB : raceA;
      expect(raceWinner.body.data.documentRevision).toBe(3);
      expect(raceWinner.body.data.appliedObjects[0].version).toBe(2);
      expect(raceLoser.body.data.rejected).toHaveLength(1);
      expect(raceLoser.body.data.rejected[0].reason).toBe('VERSION_CONFLICT');
      expect(raceLoser.body.data.rejected[0].serverObject.version).toBe(2);
      expect(raceLoser.body.data.rejected[0].serverObject.x).toBe(
        raceWinner.body.data.appliedObjects[0].x,
      );

      // 8. Soft-delete tombstone + delta sync + RESTORE preserving UUID
      const delRes = await request(app)
        .post(`/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}/ops`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${editor.access}`)
        .send({
          clientBatchId: crypto.randomUUID(),
          baseRevision: 3,
          ops: [{ kind: 'DELETE', objectId: noteId, baseVersion: 1 }],
        });
      expect(delRes.status).toBe(200);
      expect(delRes.body.data.documentRevision).toBe(4);
      expect(delRes.body.data.appliedObjects[0].deletedAt).not.toBeNull();

      // Full load excludes tombstone (6 seeded + rectId = 7)
      const fullAfterDel = await request(app)
        .get(`/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`);
      expect(fullAfterDel.body.data.objects).toHaveLength(7);

      // Delta sync sinceRevision=3 returns tombstone for noteId
      const deltaRes = await request(app)
        .get(`/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}?sinceRevision=3`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`);
      expect(deltaRes.status).toBe(200);
      expect(deltaRes.body.data.isDelta).toBe(true);
      expect(deltaRes.body.data.objects).toHaveLength(1);
      expect(deltaRes.body.data.objects[0].id).toBe(noteId);
      expect(deltaRes.body.data.objects[0].deletedAt).not.toBeNull();

      // Restore brings noteId back cleanly at version 3
      const restoreRes = await request(app)
        .post(`/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}/ops`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${editor.access}`)
        .send({
          clientBatchId: crypto.randomUUID(),
          baseRevision: 4,
          ops: [{ kind: 'RESTORE', objectId: noteId, baseVersion: 2 }],
        });
      expect(restoreRes.status).toBe(200);
      expect(restoreRes.body.data.documentRevision).toBe(5);
      expect(restoreRes.body.data.appliedObjects[0].deletedAt).toBeNull();
      expect(restoreRes.body.data.appliedObjects[0].version).toBe(3);

      // 9. groupId round-trip persistence across CREATE, UPDATE, snapshot GET & delta GET (6E.1)
      const groupId = crypto.randomUUID();
      const groupRes = await request(app)
        .post(`/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}/ops`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${editor.access}`)
        .send({
          clientBatchId: crypto.randomUUID(),
          baseRevision: 5,
          ops: [
            {
              kind: 'UPDATE',
              objectId: rectId,
              baseVersion: 2,
              patch: {
                props: {
                  stroke: '#7C3AED',
                  fill: '#EDE9FE',
                  strokeWidth: 2,
                  cornerRadius: 12,
                  groupId,
                },
              },
            },
            {
              kind: 'UPDATE',
              objectId: noteId,
              baseVersion: 3,
              patch: {
                props: {
                  text: 'Fresh sticky',
                  fill: '#FCE7F3',
                  textColor: '#111837',
                  fontSize: 15,
                  groupId,
                },
              },
            },
          ],
        });
      expect(groupRes.status).toBe(200);
      expect(groupRes.body.data.documentRevision).toBe(6);
      expect(groupRes.body.data.appliedObjects).toHaveLength(2);
      expect(groupRes.body.data.appliedObjects[0].props.groupId).toBe(groupId);
      expect(groupRes.body.data.appliedObjects[1].props.groupId).toBe(groupId);

      // Snapshot GET preserves groupId
      const snapGrouped = await request(app)
        .get(`/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`);
      const groupedRect = snapGrouped.body.data.objects.find((o: { id: string }) => o.id === rectId);
      const groupedNote = snapGrouped.body.data.objects.find((o: { id: string }) => o.id === noteId);
      expect(groupedRect.props.groupId).toBe(groupId);
      expect(groupedNote.props.groupId).toBe(groupId);

      // Delta GET preserves groupId
      const deltaGrouped = await request(app)
        .get(`/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}?sinceRevision=5`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`);
      expect(deltaGrouped.body.data.objects).toHaveLength(2);
      expect(deltaGrouped.body.data.objects.every((o: { props: { groupId?: string } }) => o.props.groupId === groupId)).toBe(true);

      // 10. Metadata PATCH updates title, gridEnabled, and shared viewportJson; records ActivityLog
      const metaRes = await request(app)
        .patch(`/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${editor.access}`)
        .send({
          title: 'Architecture Board',
          gridEnabled: false,
          viewport: { x: -40, y: 20, scale: 1.25 },
        });
      expect(metaRes.status).toBe(200);
      expect(metaRes.body.data.document.title).toBe('Architecture Board');
      expect(metaRes.body.data.document.gridEnabled).toBe(false);
      expect(metaRes.body.data.document.viewport).toEqual({ x: -40, y: 20, scale: 1.25 });

      expect(
        await db.activityLog.count({ where: { workspaceId: wsA.workspaceId, action: 'DOCUMENT_EDITED' } }),
      ).toBe(1);

      // 10. Archived workspace blocks PATCH and POST /ops with 409 WORKSPACE_ARCHIVED
      expect(
        (
          await request(app)
            .patch(`/api/workspaces/${wsA.workspaceId}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
            .send({ isArchived: true })
        ).status,
      ).toBe(200);

      expect(
        (
          await request(app)
            .patch(`/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
            .send({ gridEnabled: true })
        ).status,
      ).toBe(409);

      const archOps = await request(app)
        .post(`/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}/ops`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
        .send({
          clientBatchId: crypto.randomUUID(),
          baseRevision: 5,
          ops: [{ kind: 'DELETE', objectId: noteId, baseVersion: 3 }],
        });
      expect(archOps.status).toBe(409);
      expect(archOps.body.error.code).toBe('WORKSPACE_ARCHIVED');
    },
    150_000,
  );
});
