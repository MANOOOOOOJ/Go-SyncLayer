import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { disconnectDatabase, getPrismaClient } from '../config/db.js';
import { env } from '../config/env.js';
import {
  acceptInvitationByToken,
  createWorkspaceInvitation,
} from '../services/invitation.service.js';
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

describeDb('Phase 5 Workspaces, Invitations, Templates & Explore (real PostgreSQL)', () => {
  const app = createApp();
  const createdEmails: string[] = [];
  const createdWorkspaceIds: string[] = [];
  let guardPassed = false;

  async function createUser(label: string) {
    const email = createSyntheticTestEmail(`p5-${label}`);
    createdEmails.push(email);
    const res = await request(app)
      .post('/api/auth/register')
      .send({ name: `P5 ${label}`, email, password: getSyntheticTestPassword('primary') });
    expect(res.status).toBe(201);
    const access = cookieVal(res.headers['set-cookie'] as unknown as string[], ACCESS_COOKIE_NAME)!;
    return { id: res.body.data.user.id as string, email, access };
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
    'enforces CRUD, RBAC, archive locks, fragment-based invites, concurrent maxUses, rollback integrity, ownership transfer, templates, and public Explore privacy',
    async () => {
      const db = getPrismaClient();
      const userA = await createUser('owner');
      const userB = await createUser('editor');
      const userC = await createUser('third');
      const userD = await createUser('fourth');
      const marker = crypto.randomUUID().slice(0, 8);

      // 1. Templates endpoint (5C)
      const tplRes = await request(app).get('/api/templates');
      expect(tplRes.status).toBe(200);
      expect(tplRes.body.data.templates).toHaveLength(7);
      expect((await request(app).get('/api/templates/nonexistent')).status).toBe(404);

      // 2. Unknown template rejected
      const badTpl = await request(app)
        .post('/api/workspaces')
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${userA.access}`)
        .send({ name: 'Bad Tpl', templateKey: 'does-not-exist' });
      expect(badTpl.status).toBe(400);

      // 3. Create PRIVATE workspace from brainstorming-board template (5A + 5C)
      const privateRes = await request(app)
        .post('/api/workspaces')
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${userA.access}`)
        .send({
          name: `Private Lab ${marker}`,
          description: 'Internal sprint ideas',
          coverKey: 'design-pink',
          visibility: 'PRIVATE',
          templateKey: 'brainstorming-board',
        });
      expect(privateRes.status).toBe(201);
      const privateWsId = privateRes.body.data.workspace.id as string;
      createdWorkspaceIds.push(privateWsId);
      expect(privateRes.body.data.workspace.myRole).toBe('OWNER');
      expect(privateRes.body.data.workspace.documents).toHaveLength(1);

      const seededObjects = await db.canvasObject.count({
        where: { documentId: privateRes.body.data.workspace.primaryDocumentId },
      });
      expect(seededObjects).toBe(6);

      const activityCount = await db.activityLog.count({
        where: { workspaceId: privateWsId, action: 'WORKSPACE_CREATED' },
      });
      expect(activityCount).toBe(1);

      // Non-member requesting PRIVATE workspace receives 404 (no existence leak)
      expect(
        (
          await request(app)
            .get(`/api/workspaces/${privateWsId}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${userB.access}`)
        ).status,
      ).toBe(404);

      // 4. Email-bound invitation uses fragment path & body POST (never URL query/path) (5B)
      const emailInviteRes = await request(app)
        .post(`/api/workspaces/${privateWsId}/invitations`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${userA.access}`)
        .send({ inviteeEmail: userB.email, role: 'EDITOR' });
      expect(emailInviteRes.status).toBe(201);
      const emailRawToken = emailInviteRes.body.data.rawToken as string;
      const emailInvitePath = emailInviteRes.body.data.invitePath as string;
      expect(emailInvitePath).toBe(`/invite#token=${emailRawToken}`);
      expect(emailInvitePath).not.toContain('?token=');

      // List invitations never leaks rawToken or tokenHash
      const listInvRes = await request(app)
        .get(`/api/workspaces/${privateWsId}/invitations`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${userA.access}`);
      expect(listInvRes.status).toBe(200);
      expect(JSON.stringify(listInvRes.body)).not.toContain(emailRawToken);
      expect(listInvRes.body.data.invitations[0].tokenHash).toBeUndefined();

      // Silent notification created for userB
      expect(await db.notification.count({ where: { userId: userB.id, type: 'WORKSPACE_INVITE' } })).toBe(1);

      // Preview returns masked email & VALID status
      const previewRes = await request(app)
        .post('/api/invitations/preview')
        .send({ token: emailRawToken });
      expect(previewRes.status).toBe(200);
      expect(previewRes.body.data.preview.status).toBe('VALID');
      expect(previewRes.body.data.preview.maskedEmail).not.toBe(userB.email);
      expect(previewRes.body.data.preview.workspaceId).toBeUndefined();

      // Wrong user rejected on email-bound invite
      const wrongUserAccept = await request(app)
        .post('/api/invitations/accept')
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${userC.access}`)
        .send({ token: emailRawToken });
      expect(wrongUserAccept.status).toBe(403);
      expect(wrongUserAccept.body.error.code).toBe('INVITATION_EMAIL_MISMATCH');

      // Intended user accepts & re-accept is idempotent
      const acceptB = await request(app)
        .post('/api/invitations/accept')
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${userB.access}`)
        .send({ token: emailRawToken });
      expect(acceptB.status).toBe(200);
      expect(acceptB.body.data.alreadyMember).toBe(false);
      expect(acceptB.body.data.role).toBe('EDITOR');

      const reAcceptB = await request(app)
        .post('/api/invitations/accept')
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${userB.access}`)
        .send({ token: emailRawToken });
      expect(reAcceptB.status).toBe(200);
      expect(reAcceptB.body.data.alreadyMember).toBe(true);

      // 5. Complete EDITOR & OWNER RBAC enforcement + OWNER cannot leave
      expect(
        (
          await request(app)
            .get(`/api/workspaces/${privateWsId}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${userB.access}`)
        ).status,
      ).toBe(200);
      expect(
        (
          await request(app)
            .get(`/api/workspaces/${privateWsId}/members`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${userB.access}`)
        ).status,
      ).toBe(200);
      expect(
        (
          await request(app)
            .patch(`/api/workspaces/${privateWsId}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${userB.access}`)
            .send({ name: 'Hijacked' })
        ).status,
      ).toBe(403);
      expect(
        (
          await request(app)
            .delete(`/api/workspaces/${privateWsId}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${userB.access}`)
        ).status,
      ).toBe(403);
      expect(
        (
          await request(app)
            .post(`/api/workspaces/${privateWsId}/transfer-ownership`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${userB.access}`)
            .send({ newOwnerUserId: userB.id })
        ).status,
      ).toBe(403);
      expect(
        (
          await request(app)
            .get(`/api/workspaces/${privateWsId}/invitations`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${userB.access}`)
        ).status,
      ).toBe(403);
      expect(
        (
          await request(app)
            .post(`/api/workspaces/${privateWsId}/invitations`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${userB.access}`)
            .send({ role: 'VIEWER' })
        ).status,
      ).toBe(403);
      expect(
        (
          await request(app)
            .patch(`/api/workspaces/${privateWsId}/members/${userA.id}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${userB.access}`)
            .send({ role: 'VIEWER' })
        ).status,
      ).toBe(403);
      expect(
        (
          await request(app)
            .delete(`/api/workspaces/${privateWsId}/members/${userA.id}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${userB.access}`)
        ).status,
      ).toBe(403);
      expect(
        (
          await request(app)
            .post(`/api/workspaces/${privateWsId}/leave`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${userA.access}`)
        ).status,
      ).toBe(403);
      // OWNER cannot change their own role or remove themselves via member routes
      expect(
        (
          await request(app)
            .patch(`/api/workspaces/${privateWsId}/members/${userA.id}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${userA.access}`)
            .send({ role: 'VIEWER' })
        ).status,
      ).toBe(400);
      expect(
        (
          await request(app)
            .delete(`/api/workspaces/${privateWsId}/members/${userA.id}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${userA.access}`)
        ).status,
      ).toBe(400);

      // 6. Concurrent link invite maxUses enforcement (maxUses=1, 2 concurrent non-members)
      const membersBeforeRace = await db.workspaceMember.count({
        where: { workspaceId: privateWsId },
      });
      const linkInviteRes = await request(app)
        .post(`/api/workspaces/${privateWsId}/invitations`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${userA.access}`)
        .send({ role: 'VIEWER', maxUses: 1 });
      expect(linkInviteRes.status).toBe(201);
      const linkToken = linkInviteRes.body.data.rawToken as string;
      const linkInviteId = linkInviteRes.body.data.invitation.id as string;

      const [joinC, joinD] = await Promise.all([
        request(app)
          .post('/api/invitations/accept')
          .set('Cookie', `${ACCESS_COOKIE_NAME}=${userC.access}`)
          .send({ token: linkToken }),
        request(app)
          .post('/api/invitations/accept')
          .set('Cookie', `${ACCESS_COOKIE_NAME}=${userD.access}`)
          .send({ token: linkToken }),
      ]);
      const joinStatuses = [joinC.status, joinD.status].sort();
      expect(joinStatuses).toEqual([200, 410]);

      const inviteRow = await db.invitation.findUnique({ where: { id: linkInviteId } });
      expect(inviteRow!.usesCount).toBe(1);
      const membersAfterRace = await db.workspaceMember.count({
        where: { workspaceId: privateWsId },
      });
      expect(membersAfterRace).toBe(membersBeforeRace + 1);

      // Verify full VIEWER permission matrix using whichever user won the race
      const viewer = joinC.status === 200 ? userC : userD;
      expect(
        (
          await request(app)
            .get(`/api/workspaces/${privateWsId}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`)
        ).status,
      ).toBe(200);
      expect(
        (
          await request(app)
            .get(`/api/workspaces/${privateWsId}/members`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`)
        ).status,
      ).toBe(200);
      expect(
        (
          await request(app)
            .patch(`/api/workspaces/${privateWsId}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`)
            .send({ name: 'Viewer Denied' })
        ).status,
      ).toBe(403);
      expect(
        (
          await request(app)
            .delete(`/api/workspaces/${privateWsId}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`)
        ).status,
      ).toBe(403);
      expect(
        (
          await request(app)
            .post(`/api/workspaces/${privateWsId}/transfer-ownership`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`)
            .send({ newOwnerUserId: viewer.id })
        ).status,
      ).toBe(403);
      expect(
        (
          await request(app)
            .get(`/api/workspaces/${privateWsId}/invitations`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`)
        ).status,
      ).toBe(403);
      expect(
        (
          await request(app)
            .post(`/api/workspaces/${privateWsId}/invitations`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`)
            .send({ role: 'VIEWER' })
        ).status,
      ).toBe(403);
      expect(
        (
          await request(app)
            .patch(`/api/workspaces/${privateWsId}/members/${userB.id}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`)
            .send({ role: 'VIEWER' })
        ).status,
      ).toBe(403);
      expect(
        (
          await request(app)
            .delete(`/api/workspaces/${privateWsId}/members/${userB.id}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`)
        ).status,
      ).toBe(403);
      // OWNER promotes viewer to EDITOR, then back to VIEWER
      expect(
        (
          await request(app)
            .patch(`/api/workspaces/${privateWsId}/members/${viewer.id}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${userA.access}`)
            .send({ role: 'EDITOR' })
        ).status,
      ).toBe(200);
      expect(
        (
          await request(app)
            .patch(`/api/workspaces/${privateWsId}/members/${viewer.id}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${userA.access}`)
            .send({ role: 'VIEWER' })
        ).status,
      ).toBe(200);
      // VIEWER can leave cleanly
      expect(
        (
          await request(app)
            .post(`/api/workspaces/${privateWsId}/leave`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`)
        ).status,
      ).toBe(200);

      // 7. Revoke invite blocks subsequent preview/accept
      const revInviteRes = await request(app)
        .post(`/api/workspaces/${privateWsId}/invitations`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${userA.access}`)
        .send({ role: 'VIEWER', maxUses: 5 });
      const revToken = revInviteRes.body.data.rawToken as string;
      const revId = revInviteRes.body.data.invitation.id as string;
      expect(
        (
          await request(app)
            .delete(`/api/workspaces/${privateWsId}/invitations/${revId}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${userA.access}`)
        ).status,
      ).toBe(200);
      expect(
        (await request(app).post('/api/invitations/preview').send({ token: revToken })).body.data
          .preview.status,
      ).toBe('REVOKED');

      // 8. Archived workspace restrictions enforced server-side
      expect(
        (
          await request(app)
            .patch(`/api/workspaces/${privateWsId}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${userA.access}`)
            .send({ isArchived: true })
        ).status,
      ).toBe(200);

      expect(
        (
          await request(app)
            .patch(`/api/workspaces/${privateWsId}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${userA.access}`)
            .send({ name: 'Should Fail' })
        ).status,
      ).toBe(409);

      expect(
        (
          await request(app)
            .post(`/api/workspaces/${privateWsId}/invitations`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${userA.access}`)
            .send({ role: 'VIEWER' })
        ).status,
      ).toBe(409);

      // Restore workspace
      expect(
        (
          await request(app)
            .patch(`/api/workspaces/${privateWsId}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${userA.access}`)
            .send({ isArchived: false })
        ).status,
      ).toBe(200);

      // 9. Atomic ownership transfer preserves exactly 1 OWNER matching workspace.ownerId
      const xferRes = await request(app)
        .post(`/api/workspaces/${privateWsId}/transfer-ownership`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${userA.access}`)
        .send({ newOwnerUserId: userB.id });
      expect(xferRes.status).toBe(200);
      expect(xferRes.body.data.workspace.ownerId).toBe(userB.id);
      expect(xferRes.body.data.workspace.myRole).toBe('EDITOR');

      const ownersAfter = await db.workspaceMember.findMany({
        where: { workspaceId: privateWsId, role: 'OWNER' },
      });
      expect(ownersAfter).toHaveLength(1);
      expect(ownersAfter[0]!.userId).toBe(userB.id);

      // Old owner (now EDITOR) can no longer PATCH workspace; new owner can!
      expect(
        (
          await request(app)
            .patch(`/api/workspaces/${privateWsId}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${userA.access}`)
            .send({ name: 'Old Owner Denied' })
        ).status,
      ).toBe(403);
      expect(
        (
          await request(app)
            .patch(`/api/workspaces/${privateWsId}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${userB.access}`)
            .send({ name: `Transferred Lab ${marker}` })
        ).status,
      ).toBe(200);

      // 10. Public Explore privacy (5D): only PUBLIC non-archived boards appear (never PRIVATE or TEAM)
      const teamRes = await request(app)
        .post('/api/workspaces')
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${userA.access}`)
        .send({
          name: `Team Board ${marker}`,
          visibility: 'TEAM',
          templateKey: 'mind-map',
        });
      expect(teamRes.status).toBe(201);
      const teamWsId = teamRes.body.data.workspace.id as string;
      createdWorkspaceIds.push(teamWsId);
      expect((await request(app).get(`/api/workspaces/${teamWsId}`)).status).toBe(404);

      const publicRes = await request(app)
        .post('/api/workspaces')
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${userA.access}`)
        .send({
          name: `Public Board ${marker}`,
          visibility: 'PUBLIC',
          templateKey: 'flowchart',
        });
      expect(publicRes.status).toBe(201);
      const publicWsId = publicRes.body.data.workspace.id as string;
      createdWorkspaceIds.push(publicWsId);

      // Signed-out caller can view PUBLIC workspace read-only
      const publicView = await request(app).get(`/api/workspaces/${publicWsId}`);
      expect(publicView.status).toBe(200);
      expect(publicView.body.data.workspace.myRole).toBeNull();
      expect(publicView.body.data.workspace.permissions.canWriteCanvas).toBe(false);

      // Explore returns Public Board, NEVER Private/Transferred Lab or Team Board
      const exploreRes = await request(app).get(`/api/explore?q=${marker}`);
      expect(exploreRes.status).toBe(200);
      const exploreIds = exploreRes.body.data.items.map((w: { id: string }) => w.id);
      expect(exploreIds).toContain(publicWsId);
      expect(exploreIds).not.toContain(privateWsId);
      expect(exploreIds).not.toContain(teamWsId);

      // Old owner (now EDITOR) can leave privateWsId cleanly
      expect(
        (
          await request(app)
            .post(`/api/workspaces/${privateWsId}/leave`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${userA.access}`)
        ).status,
      ).toBe(200);

      // Archiving PUBLIC board immediately removes it from Explore & returns 404 to non-members
      expect(
        (
          await request(app)
            .patch(`/api/workspaces/${publicWsId}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${userA.access}`)
            .send({ isArchived: true })
        ).status,
      ).toBe(200);
      expect((await request(app).get(`/api/workspaces/${publicWsId}`)).status).toBe(404);
      const exploreAfterArchive = await request(app).get(`/api/explore?q=${marker}`);
      expect(exploreAfterArchive.body.data.items).toHaveLength(0);

      // Delete workspace (OWNER only)
      expect(
        (
          await request(app)
            .delete(`/api/workspaces/${publicWsId}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${userA.access}`)
        ).status,
      ).toBe(200);
    },
    150_000,
  );

  it(
    'Phase 7D.2: allows non-owner leave on archived workspace and handles archive/delete/transfer races cleanly without deadlocks or partial writes',
    async () => {
      const db = getPrismaClient();
      const owner = await createUser('d2-owner');
      const editor = await createUser('d2-editor');
      const joiner = await createUser('d2-joiner');

      // 1. Archived workspace: non-owner leave ALLOWED (200), owner leave BLOCKED (403),
      //    and role/remove/invite/accept remain rejected (409/410).
      const archWsRes = await request(app)
        .post('/api/workspaces')
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
        .send({ name: 'D2 Archive Policy', visibility: 'PRIVATE' });
      expect(archWsRes.status).toBe(201);
      const archWsId = archWsRes.body.data.workspace.id as string;
      createdWorkspaceIds.push(archWsId);

      // Setup invitations via service helpers so the single-IP inviteRateLimiter (20/15m)
      // retains headroom for the actual HTTP race calls below without weakening rate limits.
      const edInv = await createWorkspaceInvitation(archWsId, 'D2 Archive Policy', owner.id, false, {
        inviteeEmail: editor.email,
        role: 'EDITOR',
        expiresInHours: 24,
      });
      await acceptInvitationByToken(edInv.rawToken, {
        id: editor.id,
        email: editor.email,
        name: 'P5 d2-editor',
      });

      const pendingInv = await createWorkspaceInvitation(
        archWsId,
        'D2 Archive Policy',
        owner.id,
        false,
        { role: 'VIEWER', maxUses: 2, expiresInHours: 24 },
      );
      const pendingToken = pendingInv.rawToken;

      expect(
        (
          await request(app)
            .patch(`/api/workspaces/${archWsId}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
            .send({ isArchived: true })
        ).status,
      ).toBe(200);

      expect(
        (
          await request(app)
            .patch(`/api/workspaces/${archWsId}/members/${editor.id}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
            .send({ role: 'VIEWER' })
        ).status,
      ).toBe(409);
      expect(
        (
          await request(app)
            .delete(`/api/workspaces/${archWsId}/members/${editor.id}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
        ).status,
      ).toBe(409);
      expect(
        (
          await request(app)
            .post('/api/invitations/accept')
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${joiner.access}`)
            .send({ token: pendingToken })
        ).status,
      ).toBe(410);
      expect(
        (
          await request(app)
            .post(`/api/workspaces/${archWsId}/leave`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
        ).status,
      ).toBe(403);
      expect(
        (
          await request(app)
            .post(`/api/workspaces/${archWsId}/leave`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${editor.access}`)
        ).status,
      ).toBe(200);
      expect(
        await db.workspaceMember.findUnique({
          where: { workspaceId_userId: { workspaceId: archWsId, userId: editor.id } },
        }),
      ).toBeNull();

      // 2. Concurrent archive vs createInvitation & updateMemberRole (no 40P01 deadlock, no partial writes).
      const raceWsRes = await request(app)
        .post('/api/workspaces')
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
        .send({ name: 'D2 Archive Race', visibility: 'PRIVATE' });
      expect(raceWsRes.status, JSON.stringify(raceWsRes.body)).toBe(201);
      const raceWsId = raceWsRes.body.data.workspace.id as string;
      createdWorkspaceIds.push(raceWsId);
      const edInv2 = await createWorkspaceInvitation(raceWsId, 'D2 Archive Race', owner.id, false, {
        inviteeEmail: editor.email,
        role: 'EDITOR',
        expiresInHours: 24,
      });
      await acceptInvitationByToken(edInv2.rawToken, {
        id: editor.id,
        email: editor.email,
        name: 'P5 d2-editor',
      });

      const invCountBefore = await db.invitation.count({ where: { workspaceId: raceWsId } });
      const [archRace, invRace, roleRace] = await Promise.all([
        request(app)
          .patch(`/api/workspaces/${raceWsId}`)
          .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
          .send({ isArchived: true }),
        request(app)
          .post(`/api/workspaces/${raceWsId}/invitations`)
          .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
          .send({ role: 'VIEWER', maxUses: 2 }),
        request(app)
          .patch(`/api/workspaces/${raceWsId}/members/${editor.id}`)
          .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
          .send({ role: 'VIEWER' }),
      ]);
      expect(archRace.status).toBe(200);
      expect([201, 409]).toContain(invRace.status);
      expect([200, 409]).toContain(roleRace.status);
      if (invRace.status === 409) {
        expect(invRace.body.error.code).toBe('WORKSPACE_ARCHIVED');
        expect(await db.invitation.count({ where: { workspaceId: raceWsId } })).toBe(invCountBefore);
      }
      if (roleRace.status === 409) {
        expect(roleRace.body.error.code).toBe('WORKSPACE_ARCHIVED');
        const memRow = await db.workspaceMember.findUniqueOrThrow({
          where: { workspaceId_userId: { workspaceId: raceWsId, userId: editor.id } },
        });
        expect(memRow.role).toBe('EDITOR');
      }

      // 3. Concurrent deleteWorkspace vs acceptInvitationByToken (no 40P01, clean 404/410 if delete wins).
      const delWsRes = await request(app)
        .post('/api/workspaces')
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
        .send({ name: 'D2 Delete Race', visibility: 'PRIVATE' });
      expect(delWsRes.status, JSON.stringify(delWsRes.body)).toBe(201);
      const delWsId = delWsRes.body.data.workspace.id as string;
      createdWorkspaceIds.push(delWsId);
      const delInv = await createWorkspaceInvitation(delWsId, 'D2 Delete Race', owner.id, false, {
        role: 'VIEWER',
        maxUses: 2,
        expiresInHours: 24,
      });
      const delToken = delInv.rawToken;

      const [delRes, accRes] = await Promise.all([
        request(app)
          .delete(`/api/workspaces/${delWsId}`)
          .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`),
        request(app)
          .post('/api/invitations/accept')
          .set('Cookie', `${ACCESS_COOKIE_NAME}=${joiner.access}`)
          .send({ token: delToken }),
      ]);
      expect(delRes.status).toBe(200);
      expect([200, 404]).toContain(accRes.status);
      expect(await db.workspace.findUnique({ where: { id: delWsId } })).toBeNull();
      expect(await db.workspaceMember.count({ where: { workspaceId: delWsId } })).toBe(0);
      expect(await db.invitation.count({ where: { workspaceId: delWsId } })).toBe(0);

      // 4. Concurrent transferOwnership vs updateMemberRole (no 40P01, single OWNER invariant preserved).
      const xfWsRes = await request(app)
        .post('/api/workspaces')
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
        .send({ name: 'D2 Transfer Race', visibility: 'PRIVATE' });
      const xfWsId = xfWsRes.body.data.workspace.id as string;
      createdWorkspaceIds.push(xfWsId);
      const edInv3 = await createWorkspaceInvitation(xfWsId, 'D2 Transfer Race', owner.id, false, {
        inviteeEmail: editor.email,
        role: 'EDITOR',
        expiresInHours: 24,
      });
      await acceptInvitationByToken(edInv3.rawToken, {
        id: editor.id,
        email: editor.email,
        name: 'P5 d2-editor',
      });

      const [xfRes, mrRes] = await Promise.all([
        request(app)
          .post(`/api/workspaces/${xfWsId}/transfer-ownership`)
          .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
          .send({ newOwnerUserId: editor.id }),
        request(app)
          .patch(`/api/workspaces/${xfWsId}/members/${editor.id}`)
          .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
          .send({ role: 'VIEWER' }),
      ]);
      expect(xfRes.status).toBe(200);
      expect([200, 403]).toContain(mrRes.status);
      const owners = await db.workspaceMember.findMany({
        where: { workspaceId: xfWsId, role: 'OWNER' },
      });
      const wsRow = await db.workspace.findUniqueOrThrow({ where: { id: xfWsId } });
      expect(owners).toHaveLength(1);
      expect(owners[0]!.userId).toBe(wsRow.ownerId);
    },
    150_000,
  );
});
