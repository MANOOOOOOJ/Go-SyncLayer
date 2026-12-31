import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { disconnectDatabase, getPrismaClient } from '../config/db.js';
import { env } from '../config/env.js';
import { setAssetStorage } from '../storage/assetStorage.js';
import { InMemoryAssetStorage } from '../storage/inMemoryAssetStorage.js';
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

function makePng(width: number, height: number): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8;
  ihdrData[9] = 6;
  const ihdr = Buffer.concat([
    Buffer.from([0, 0, 0, 13]),
    Buffer.from('IHDR', 'ascii'),
    ihdrData,
    Buffer.alloc(4),
  ]);
  const iend = Buffer.concat([
    Buffer.from([0, 0, 0, 0]),
    Buffer.from('IEND', 'ascii'),
    Buffer.alloc(4),
  ]);
  return Buffer.concat([sig, ihdr, iend]);
}

/**
 * Live Neon PostgreSQL integration test for Phase 6E.3 using injected `InMemoryAssetStorage`
 * (zero live Cloudflare R2 credentials configured or contacted).
 */
describeDb('Phase 6E.3 WorkspaceAsset & IMAGE Canvas Ops (real Neon + InMemoryAssetStorage)', () => {
  const app = createApp();
  const memStorage = new InMemoryAssetStorage();
  const createdEmails: string[] = [];
  const createdWorkspaceIds: string[] = [];
  let guardPassed = false;

  beforeAll(() => {
    assertAllowedTestDatabase();
    guardPassed = true;
    setAssetStorage(memStorage);
  });

  afterAll(async () => {
    setAssetStorage(undefined);
    memStorage.clear();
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

  async function createUser(label: string) {
    const email = createSyntheticTestEmail(`p6e3-${label}`);
    createdEmails.push(email);
    const res = await request(app)
      .post('/api/auth/register')
      .send({ name: `A ${label}`, email, password: getSyntheticTestPassword('primary') });
    expect(res.status).toBe(201);
    const access = cookieVal(res.headers['set-cookie'] as unknown as string[], ACCESS_COOKIE_NAME)!;
    return { id: res.body.data.user.id as string, email, access };
  }

  async function createWorkspace(access: string, name: string, visibility: 'PRIVATE' | 'TEAM' | 'PUBLIC') {
    const res = await request(app)
      .post('/api/workspaces')
      .set('Cookie', `${ACCESS_COOKIE_NAME}=${access}`)
      .send({ name, visibility });
    expect(res.status).toBe(201);
    const ws = res.body.data.workspace;
    createdWorkspaceIds.push(ws.id as string);
    return { workspaceId: ws.id as string, documentId: ws.primaryDocumentId as string };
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

  it(
    'verifies live Neon asset RBAC, cross-workspace isolation, IMAGE CREATE/UPDATE/RESTORE, ?force=true refusal, concurrent DELETE vs /ops locking, and workspace delete cleanup',
    async () => {
      const db = getPrismaClient();
      const owner = await createUser('owner');
      const editor = await createUser('editor');
      const viewer = await createUser('viewer');
      const outsider = await createUser('outsider');

      const wsA = await createWorkspace(owner.access, 'Assets Lab A', 'PRIVATE');
      const wsB = await createWorkspace(outsider.access, 'Assets Lab B', 'PRIVATE');
      await inviteAndAccept(owner.access, wsA.workspaceId, editor, 'EDITOR');
      await inviteAndAccept(owner.access, wsA.workspaceId, viewer, 'VIEWER');

      const png = makePng(320, 240);

      // 1. RBAC: unauth 401, VIEWER 403, OWNER & EDITOR 201
      expect(
        (
          await request(app)
            .post(`/api/workspaces/${wsA.workspaceId}/assets`)
            .attach('file', png, { filename: 'a.png', contentType: 'image/png' })
        ).status,
      ).toBe(401);
      expect(
        (
          await request(app)
            .post(`/api/workspaces/${wsA.workspaceId}/assets`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`)
            .attach('file', png, { filename: 'a.png', contentType: 'image/png' })
        ).status,
      ).toBe(403);

      const uploadA = await request(app)
        .post(`/api/workspaces/${wsA.workspaceId}/assets`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
        .attach('file', png, { filename: 'diagram.png', contentType: 'image/png' });
      expect(uploadA.status).toBe(201);
      const assetAId = uploadA.body.data.asset.id as string;
      expect(uploadA.body.data.asset).toMatchObject({
        workspaceId: wsA.workspaceId,
        mimeType: 'image/png',
        width: 320,
        height: 240,
      });

      const uploadB = await request(app)
        .post(`/api/workspaces/${wsB.workspaceId}/assets`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${outsider.access}`)
        .attach('file', png, { filename: 'secret-b.png', contentType: 'image/png' });
      expect(uploadB.status).toBe(201);
      const assetBId = uploadB.body.data.asset.id as string;

      // 2. Cross-workspace GET/DELETE isolation (404) & hardened GET headers
      expect(
        (
          await request(app)
            .get(`/api/workspaces/${wsA.workspaceId}/assets/${assetBId}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
        ).status,
      ).toBe(404);
      const getA = await request(app)
        .get(`/api/workspaces/${wsA.workspaceId}/assets/${assetAId}`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${viewer.access}`);
      expect(getA.status).toBe(200);
      expect(getA.headers['x-content-type-options']).toBe('nosniff');
      expect(getA.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
      expect(getA.headers['cross-origin-resource-policy']).toBe('cross-origin');
      expect(getA.headers['cache-control']).toBe('private, max-age=3600');

      // 3. Forged cross-workspace assetId on CREATE IMAGE rejected with ASSET_NOT_FOUND, zero rev bump
      const opsUrlA = `/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}/ops`;
      const forgedCreate = await request(app)
        .post(opsUrlA)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${editor.access}`)
        .send({
          clientBatchId: crypto.randomUUID(),
          baseRevision: 0,
          ops: [
            {
              kind: 'CREATE',
              object: {
                id: crypto.randomUUID(),
                documentId: wsA.documentId,
                type: 'IMAGE',
                x: 10,
                y: 20,
                width: 320,
                height: 240,
                rotation: 0,
                zIndex: 1,
                props: { assetId: assetBId, naturalWidth: 320, naturalHeight: 240 },
                version: 1,
                deletedAt: null,
              },
            },
          ],
        });
      expect(forgedCreate.status).toBe(200);
      expect(forgedCreate.body.data.documentRevision).toBe(0);
      expect(forgedCreate.body.data.rejected[0].reason).toBe('ASSET_NOT_FOUND');

      // 4. Valid IMAGE CREATE -> UPDATE (alt, groupId, resize) -> snapshot & delta GET persistence
      const imgObjId = crypto.randomUUID();
      const groupId = crypto.randomUUID();
      const createImg = await request(app)
        .post(opsUrlA)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${editor.access}`)
        .send({
          clientBatchId: crypto.randomUUID(),
          baseRevision: 0,
          ops: [
            {
              kind: 'CREATE',
              object: {
                id: imgObjId,
                documentId: wsA.documentId,
                type: 'IMAGE',
                x: 100,
                y: 120,
                width: 320,
                height: 240,
                rotation: 0,
                zIndex: 1,
                props: { assetId: assetAId, naturalWidth: 320, naturalHeight: 240, alt: 'Init' },
                version: 1,
                deletedAt: null,
              },
            },
          ],
        });
      expect(createImg.status).toBe(200);
      expect(createImg.body.data.documentRevision).toBe(1);
      expect(createImg.body.data.appliedObjects[0].type).toBe('IMAGE');

      // Forged UPDATE attempting to swap in foreign assetBId rejected with ASSET_NOT_FOUND
      const forgedUpdate = await request(app)
        .post(opsUrlA)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${editor.access}`)
        .send({
          clientBatchId: crypto.randomUUID(),
          baseRevision: 1,
          ops: [
            {
              kind: 'UPDATE',
              objectId: imgObjId,
              baseVersion: 1,
              patch: {
                props: { assetId: assetBId, naturalWidth: 320, naturalHeight: 240 },
              },
            },
          ],
        });
      expect(forgedUpdate.status).toBe(200);
      expect(forgedUpdate.body.data.documentRevision).toBe(1);
      expect(forgedUpdate.body.data.rejected[0].reason).toBe('ASSET_NOT_FOUND');

      const updateImg = await request(app)
        .post(opsUrlA)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${editor.access}`)
        .send({
          clientBatchId: crypto.randomUUID(),
          baseRevision: 1,
          ops: [
            {
              kind: 'UPDATE',
              objectId: imgObjId,
              baseVersion: 1,
              patch: {
                width: 240,
                height: 180,
                props: {
                  assetId: assetAId,
                  naturalWidth: 320,
                  naturalHeight: 240,
                  alt: 'Updated diagram',
                  groupId,
                },
              },
            },
          ],
        });
      expect(updateImg.status).toBe(200);
      expect(updateImg.body.data.documentRevision).toBe(2);

      // Delta sync returns IMAGE object with alt & groupId intact
      const delta = await request(app)
        .get(`/api/workspaces/${wsA.workspaceId}/documents/${wsA.documentId}?sinceRevision=1`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`);
      expect(delta.status).toBe(200);
      expect(delta.body.data.objects[0]).toMatchObject({
        id: imgObjId,
        type: 'IMAGE',
        width: 240,
        height: 180,
        props: { assetId: assetAId, alt: 'Updated diagram', groupId },
      });

      // 5. No `?force=true` bypass: active ref blocks DELETE with 409 ASSET_IN_USE
      const delActive = await request(app)
        .delete(`/api/workspaces/${wsA.workspaceId}/assets/${assetAId}?force=true`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`);
      expect(delActive.status).toBe(409);
      expect(delActive.body.error.code).toBe('ASSET_IN_USE');

      // Soft-delete IMAGE object -> tombstone STILL blocks DELETE (preserves Undo/Redo)
      const softDel = await request(app)
        .post(opsUrlA)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${editor.access}`)
        .send({
          clientBatchId: crypto.randomUUID(),
          baseRevision: 2,
          ops: [{ kind: 'DELETE', objectId: imgObjId, baseVersion: 2 }],
        });
      expect(softDel.status).toBe(200);
      expect(softDel.body.data.documentRevision).toBe(3);

      const delTombstoned = await request(app)
        .delete(`/api/workspaces/${wsA.workspaceId}/assets/${assetAId}`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`);
      expect(delTombstoned.status).toBe(409);
      expect(delTombstoned.body.error.code).toBe('ASSET_IN_USE');

      // RESTORE succeeds while asset exists
      const restoreRes = await request(app)
        .post(opsUrlA)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${editor.access}`)
        .send({
          clientBatchId: crypto.randomUUID(),
          baseRevision: 3,
          ops: [{ kind: 'RESTORE', objectId: imgObjId, baseVersion: 3 }],
        });
      expect(restoreRes.status).toBe(200);
      expect(restoreRes.body.data.documentRevision).toBe(4);
      expect(restoreRes.body.data.appliedObjects[0].deletedAt).toBeNull();

      // 6. Real PostgreSQL concurrency test: DELETE /assets/:id (FOR UPDATE) vs POST /ops CREATE IMAGE (FOR SHARE)
      for (let i = 0; i < 3; i += 1) {
        const raceUpload = await request(app)
          .post(`/api/workspaces/${wsA.workspaceId}/assets`)
          .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
          .attach('file', png, { filename: `race-${i}.png`, contentType: 'image/png' });
        expect(raceUpload.status).toBe(201);
        const raceAssetId = raceUpload.body.data.asset.id as string;
        const raceObjId = crypto.randomUUID();
        const raceAssetRow = await db.workspaceAsset.findUniqueOrThrow({ where: { id: raceAssetId } });

        const [delRes, createRes] = await Promise.all([
          request(app)
            .delete(`/api/workspaces/${wsA.workspaceId}/assets/${raceAssetId}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`),
          request(app)
            .post(opsUrlA)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${editor.access}`)
            .send({
              clientBatchId: crypto.randomUUID(),
              baseRevision: 4 + i,
              ops: [
                {
                  kind: 'CREATE',
                  object: {
                    id: raceObjId,
                    documentId: wsA.documentId,
                    type: 'IMAGE',
                    x: i * 10,
                    y: 0,
                    width: 100,
                    height: 80,
                    rotation: 0,
                    zIndex: 10 + i,
                    props: { assetId: raceAssetId, naturalWidth: 320, naturalHeight: 240 },
                    version: 1,
                    deletedAt: null,
                  },
                },
              ],
            }),
        ]);

        expect(createRes.status).toBe(200);
        if (delRes.status === 200) {
          // DELETE won: CREATE must have rejected with ASSET_NOT_FOUND, zero DB object, storage key deleted.
          expect(createRes.body.data.rejected[0]?.reason).toBe('ASSET_NOT_FOUND');
          expect(await db.canvasObject.findUnique({ where: { id: raceObjId } })).toBeNull();
          expect(await db.workspaceAsset.findUnique({ where: { id: raceAssetId } })).toBeNull();
          expect(await memStorage.exists(raceAssetRow.storageKey)).toBe(false);
        } else {
          // CREATE won: DELETE must return 409 ASSET_IN_USE, asset & storage object intact.
          expect(delRes.status).toBe(409);
          expect(delRes.body.error.code).toBe('ASSET_IN_USE');
          expect(createRes.body.data.appliedObjects).toHaveLength(1);
          expect(await db.workspaceAsset.findUnique({ where: { id: raceAssetId } })).not.toBeNull();
          expect(await memStorage.exists(raceAssetRow.storageKey)).toBe(true);
        }
      }

      // 7. Phase 7D.2: Concurrent archiveWorkspace vs deleteWorkspaceAsset (no 40P01, consistent storage/DB)
      const archAssetUpload = await request(app)
        .post(`/api/workspaces/${wsA.workspaceId}/assets`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
        .attach('file', png, { filename: 'arch-race.png', contentType: 'image/png' });
      expect(archAssetUpload.status).toBe(201);
      const archAssetId = archAssetUpload.body.data.asset.id as string;
      const archAssetRow = await db.workspaceAsset.findUniqueOrThrow({ where: { id: archAssetId } });

      const [archiveRes, delArchAssetRes] = await Promise.all([
        request(app)
          .patch(`/api/workspaces/${wsA.workspaceId}`)
          .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
          .send({ isArchived: true }),
        request(app)
          .delete(`/api/workspaces/${wsA.workspaceId}/assets/${archAssetId}`)
          .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`),
      ]);
      expect(archiveRes.status).toBe(200);
      expect([200, 409]).toContain(delArchAssetRes.status);
      if (delArchAssetRes.status === 409) {
        expect(delArchAssetRes.body.error.code).toBe('WORKSPACE_ARCHIVED');
        expect(await db.workspaceAsset.findUnique({ where: { id: archAssetId } })).not.toBeNull();
        expect(await memStorage.exists(archAssetRow.storageKey)).toBe(true);
      } else {
        expect(await db.workspaceAsset.findUnique({ where: { id: archAssetId } })).toBeNull();
        expect(await memStorage.exists(archAssetRow.storageKey)).toBe(false);
      }

      // Unarchive so workspace deletion test below remains unaffected
      expect(
        (
          await request(app)
            .patch(`/api/workspaces/${wsA.workspaceId}`)
            .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
            .send({ isArchived: false })
        ).status,
      ).toBe(200);

      // 8. Phase 7D.2: Concurrent deleteWorkspace vs deleteWorkspaceAsset (no 40P01, clean 200/404, zero orphans)
      const assetARow = await db.workspaceAsset.findUniqueOrThrow({ where: { id: assetAId } });
      expect(await memStorage.exists(assetARow.storageKey)).toBe(true);
      const delRaceUpload = await request(app)
        .post(`/api/workspaces/${wsA.workspaceId}/assets`)
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`)
        .attach('file', png, { filename: 'del-race.png', contentType: 'image/png' });
      expect(delRaceUpload.status).toBe(201);
      const delRaceAssetId = delRaceUpload.body.data.asset.id as string;
      const delRaceAssetRow = await db.workspaceAsset.findUniqueOrThrow({ where: { id: delRaceAssetId } });

      const [delWs, delAssetRace] = await Promise.all([
        request(app)
          .delete(`/api/workspaces/${wsA.workspaceId}`)
          .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`),
        request(app)
          .delete(`/api/workspaces/${wsA.workspaceId}/assets/${delRaceAssetId}`)
          .set('Cookie', `${ACCESS_COOKIE_NAME}=${owner.access}`),
      ]);
      expect(delWs.status).toBe(200);
      expect([200, 404]).toContain(delAssetRace.status);
      expect(await db.workspaceAsset.count({ where: { workspaceId: wsA.workspaceId } })).toBe(0);
      expect(await memStorage.exists(assetARow.storageKey)).toBe(false);
      if (delAssetRace.status === 200) {
        expect(await memStorage.exists(delRaceAssetRow.storageKey)).toBe(false);
      }
    },
    180_000,
  );
});
