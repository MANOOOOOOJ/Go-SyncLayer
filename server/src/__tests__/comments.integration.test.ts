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

describeDb('Phase 6E.2 Board Comments & Reactions API (real PostgreSQL)', () => {
  const app = createApp();
  const createdEmails: string[] = [];
  const createdWorkspaceIds: string[] = [];
  let guardPassed = false;

  async function createUser(label: string) {
    const email = createSyntheticTestEmail(`p6e2-${label}`);
    createdEmails.push(email);
    const res = await request(app)
      .post('/api/auth/register')
      .send({ name: `C ${label}`, email, password: getSyntheticTestPassword('primary') });
    expect(res.status).toBe(201);
    const access = cookieVal(res.headers['set-cookie'] as unknown as string[], ACCESS_COOKIE_NAME)!;
    return { id: res.body.data.user.id as string, email, access };
  }

  async function createWorkspace(
    access: string,
    name: string,
    visibility: 'PRIVATE' | 'TEAM' | 'PUBLIC',
  ) {
    const res = await request(app)
      .post('/api/workspaces')
      .set('Cookie', `${ACCESS_COOKIE_NAME}=${access}`)
      .send({ name, visibility });
    expect(res.status).toBe(201);
    const ws = res.body.data.workspace;
    createdWorkspaceIds.push(ws.id as string);
    return {
      workspaceId: ws.id as string,
      documentId: ws.primaryDocumentId as string,
    };
  }

  async function inviteAndAccept(
    ownerAccess: string,
    workspaceId: string,
    invitee: { email: string; access: string },
    role: 'EDITOR' | 'VIEWER',
  ) {
    const inv = await request(app)
      .post(`/api/workspaces/${workspaceId}/invitations`)
      .set('Cookie', `${ACCESS_COOKIE_NAME}=${ownerAccess}`)
      .send({ inviteeEmail: invitee.email, role });
    expect(inv.status).toBe(201);
    const accept = await request(app)
      .post('/api/invitations/accept')
      .set('Cookie', `${ACCESS_COOKIE_NAME}=${invitee.access}`)
      .send({ token: inv.body.data.rawToken });
    expect(accept.status).toBe(200);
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
    'enforces comment RBAC, IDOR guards, object-link survival on delete, replies, resolve/reopen, concurrent reaction uniqueness, moderation, and archive lock',
    async () => {
      const db = getPrismaClient();
      const owner = await createUser('owner');
      const editor = await createUser('editor');
      const viewer = await createUser('viewer');
      const outsider = await createUser('outsider');

      const wsA = await createWorkspace(owner.access, 'Comments Board A', 'PRIVATE');
      const wsB = await createWorkspace(outsider.access, 'Comments Board B', 'PRIVATE');
      const wsPub = await createWorkspace(owner.access, 'Comments Public', 'PUBLIC');

      await inviteAndAccept(owner.access, wsA.workspaceId, editor, 'EDITOR');
      await inviteAndAccept(owner.access, wsA.workspaceId, viewer, 'VIEWER');

      const baseA = `/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}/comments`;
      const basePub = `/api/workspaces/${wsPub.workspaceId}/documents/${wsPub.documentId}/comments`;

      // Seed one canvas object on wsA
      const objId = crypto.randomUUID();
      const createObj = await request(app)
        .post(`/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}/ops`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
        .send({
          clientBatchId: crypto.randomUUID(),
          baseRevision: 0,
          ops: [
            {
              kind: 'CREATE',
              object: {
                id: objId,
                documentId: wsA.documentId,
                type: 'STICKY',
                x: 100,
                y: 120,
                width: 200,
                height: 150,
                rotation: 0,
                zIndex: 1,
                props: { text: 'Discuss me', fill: '#FCE7F3', textColor: '#111837', fontSize: 15 },
                version: 1,
                deletedAt: null,
              },
            },
          ],
        });
      expect(createObj.status).toBe(200);

      // 1. Signed-out PUBLIC can read read-only; cannot post (401)
      const pubGet = await request(app).get(basePub);
      expect(pubGet.status).toBe(200);
      expect(pubGet.body.data.permissions).toEqual({
        canComment: false,
        canResolve: false,
        canModerate: false,
      });
      expect((await request(app).post(basePub).send({ body: 'Anon comment' })).status).toBe(401);

      // Outsider gets 404 on PRIVATE workspace comments and IDOR doc mismatch
      expect(
        (await request(app).get(baseA).set('Cookie', `${ACCESS_COOKIE_NAME}=${outsider.access}`))
          .status,
      ).toBe(404);
      expect(
        (
          await request(app)
            .get(`/api/workspaces/${wsA.workspaceId}/documents/${wsB.documentId}/comments`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
        ).status,
      ).toBe(404);

      // 2. OWNER creates object-linked comment + board-pinned comment
      const objComment = await request(app)
        .post(baseA)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
        .send({ body: 'Clarify this sticky copy', objectId: objId });
      expect(objComment.status).toBe(201);
      const threadId = objComment.body.data.comment.id as string;
      expect(objComment.body.data.comment.objectId).toBe(objId);

      const pinnedComment = await request(app)
        .post(baseA)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${editor.access}`)
        .send({ body: 'Pin at top-left zone', anchorX: 40, anchorY: 80 });
      expect(pinnedComment.status).toBe(201);
      const pinnedId = pinnedComment.body.data.comment.id as string;

      // Reject attaching a comment to a non-existent object ID
      expect(
        (
          await request(app)
            .post(baseA)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
            .send({ body: 'Ghost object', objectId: crypto.randomUUID() })
        ).status,
      ).toBe(404);

      // 3. VIEWER can create comment, reply, edit own, and react — CANNOT resolve or edit/delete others'
      const viewerGet = await request(app)
        .get(baseA)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`);
      expect(viewerGet.status).toBe(200);
      expect(viewerGet.body.data.permissions).toEqual({
        canComment: true,
        canResolve: false,
        canModerate: false,
      });

      const viewerReply = await request(app)
        .post(baseA)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`)
        .send({ body: 'Good catch — looks clearer now!', parentId: threadId });
      expect(viewerReply.status).toBe(201);
      const replyId = viewerReply.body.data.comment.id as string;

      // Nested reply-to-reply rejected (400)
      expect(
        (
          await request(app)
            .post(baseA)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`)
            .send({ body: 'Too deep', parentId: replyId })
        ).status,
      ).toBe(400);

      // Author-only edit: VIEWER can edit own reply, cannot edit OWNER's thread
      expect(
        (
          await request(app)
            .patch(`${baseA}/${replyId}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`)
            .send({ body: 'Updated viewer reply' })
        ).status,
      ).toBe(200);
      expect(
        (
          await request(app)
            .patch(`${baseA}/${threadId}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`)
            .send({ body: 'Hijacked edit' })
        ).status,
      ).toBe(403);

      // VIEWER cannot delete OWNER's comment (403) or resolve thread (403)
      expect(
        (
          await request(app)
            .delete(`${baseA}/${threadId}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`)
        ).status,
      ).toBe(403);
      expect(
        (
          await request(app)
            .post(`${baseA}/${threadId}/resolve`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`)
            .send({ resolved: true })
        ).status,
      ).toBe(403);

      // 4. Reactions: reject non-allowlisted emoji (400), concurrent identical clicks produce 1 DB row
      expect(
        (
          await request(app)
            .post(`${baseA}/${threadId}/reactions`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`)
            .send({ emoji: '🔥' })
        ).status,
      ).toBe(400);

      const [rx1, rx2] = await Promise.all([
        request(app)
          .post(`${baseA}/${threadId}/reactions`)
          .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`)
          .send({ emoji: '👍' }),
        request(app)
          .post(`${baseA}/${threadId}/reactions`)
          .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`)
          .send({ emoji: '👍' }),
      ]);
      expect(rx1.status).toBe(200);
      expect(rx2.status).toBe(200);
      expect(await db.commentReaction.count({ where: { commentId: threadId, userId: viewer.id } })).toBe(1);

      // Remove reaction (multi-byte emoji encoded cleanly)
      const delRx = await request(app)
        .delete(`${baseA}/${threadId}/reactions/${encodeURIComponent('👍')}`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`);
      expect(delRx.status).toBe(200);
      expect(delRx.body.data.reactions).toEqual([]);

      // Add a multi-code-unit heart reaction & ensure persistence
      const heartRx = await request(app)
        .post(`${baseA}/${threadId}/reactions`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
        .send({ emoji: '❤️' });
      expect(heartRx.status).toBe(200);
      expect(heartRx.body.data.reactions).toEqual([{ emoji: '❤️', count: 1, reactedByMe: true }]);

      // 5. EDITOR resolves thread; reopen via OWNER
      const resolved = await request(app)
        .post(`${baseA}/${threadId}/resolve`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${editor.access}`)
        .send({ resolved: true });
      expect(resolved.status).toBe(200);
      expect(resolved.body.data.comment.resolvedAt).not.toBeNull();

      const openList = await request(app)
        .get(`${baseA}?filter=open`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`);
      expect(openList.body.data.openCount).toBe(1);
      expect(openList.body.data.resolvedCount).toBe(1);
      expect(openList.body.data.comments.map((c: { id: string }) => c.id)).toEqual([pinnedId]);

      const reopened = await request(app)
        .post(`${baseA}/${threadId}/resolve`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
        .send({ resolved: false });
      expect(reopened.status).toBe(200);
      expect(reopened.body.data.comment.resolvedAt).toBeNull();

      // 6. Soft-deleting linked canvas object preserves the comment thread intact
      const delObj = await request(app)
        .post(`/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}/ops`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
        .send({
          clientBatchId: crypto.randomUUID(),
          baseRevision: 1,
          ops: [{ kind: 'DELETE', objectId: objId, baseVersion: 1 }],
        });
      expect(delObj.status).toBe(200);
      const afterObjDel = await request(app)
        .get(baseA)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`);
      const surviving = afterObjDel.body.data.comments.find((c: { id: string }) => c.id === threadId);
      expect(surviving).toBeDefined();
      expect(surviving.objectId).toBe(objId);
      expect(surviving.replies).toHaveLength(1);

      // 7. OWNER moderation delete removes another user's comment cleanly
      const modDel = await request(app)
        .delete(`${baseA}/${pinnedId}`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`);
      expect(modDel.status).toBe(200);
      expect(await db.boardComment.findUnique({ where: { id: pinnedId } })).toBeNull();

      // 8. Archived workspace blocks ALL comment & reaction mutations with 409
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
            .post(baseA)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
            .send({ body: 'Blocked' })
        ).status,
      ).toBe(409);
      expect(
        (
          await request(app)
            .post(`${baseA}/${threadId}/reactions`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`)
            .send({ emoji: '🎉' })
        ).status,
      ).toBe(409);
      expect(
        (
          await request(app)
            .post(`${baseA}/${threadId}/resolve`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
            .send({ resolved: true })
        ).status,
      ).toBe(409);
    },
    120_000,
  );
});
