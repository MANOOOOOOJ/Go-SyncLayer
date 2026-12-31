import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { disconnectDatabase, getPrismaClient } from '../config/db.js';
import { env } from '../config/env.js';
import { InMemoryAssetStorage } from '../storage/inMemoryAssetStorage.js';
import { setDefaultAssetStorage } from '../storage/assetStorage.js';
import {
  assertAllowedTestDatabase,
  createSyntheticTestEmail,
  getSyntheticTestPassword,
} from './helpers/testTargetGuard.js';

const hasLiveDb = env.isDatabaseConfigured && env.isAuthConfigured;
const app = createApp(() => 0);

// Minimal valid 1x1 PNG (68 bytes)
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

const SUFFIX = crypto.randomBytes(4).toString('hex');
const OWNER_EMAIL = createSyntheticTestEmail('ver-owner');
const EDITOR_EMAIL = createSyntheticTestEmail('ver-editor');
const VIEWER_EMAIL = createSyntheticTestEmail('ver-viewer');
const OUTSIDER_EMAIL = createSyntheticTestEmail('ver-outsider');
const PASSWORD = getSyntheticTestPassword('primary');

async function registerAgent(name: string, email: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/register').send({ name, email, password: PASSWORD });
  expect(res.status).toBe(201);
  return { agent, userId: res.body.data.user.id as string };
}

function makeRectOp(docId: string, id: string, x: number, zIndex: number) {
  return {
    kind: 'CREATE' as const,
    object: {
      id,
      documentId: docId,
      type: 'RECT' as const,
      x,
      y: 40,
      width: 140,
      height: 100,
      rotation: 0,
      zIndex,
      props: { stroke: '#7C3AED', fill: '#EDE9FE', strokeWidth: 2 },
      version: 1,
      deletedAt: null,
    },
  };
}

describe.skipIf(!hasLiveDb)('Phase 6E.5 board version history, RBAC, pruning & concurrency (live Neon)', () => {
  const createdUserIds: string[] = [];
  const createdWorkspaceIds: string[] = [];
  let memoryStorage: InMemoryAssetStorage;
  let guardPassed = false;

  let ownerAgent: ReturnType<typeof request.agent>;
  let editorAgent: ReturnType<typeof request.agent>;
  let viewerAgent: ReturnType<typeof request.agent>;
  let outsiderAgent: ReturnType<typeof request.agent>;
  let ownerId = '';
  let editorId = '';
  let viewerId = '';

  let publicWsId = '';
  let publicDocId = '';
  let privateWsId = '';
  let privateDocId = '';
  let otherWsId = '';
  let otherDocId = '';

  beforeAll(async () => {
    assertAllowedTestDatabase();
    guardPassed = true;
    memoryStorage = new InMemoryAssetStorage();
    setDefaultAssetStorage(memoryStorage);

    const owner = await registerAgent('Ver Owner', OWNER_EMAIL);
    const editor = await registerAgent('Ver Editor', EDITOR_EMAIL);
    const viewer = await registerAgent('Ver Viewer', VIEWER_EMAIL);
    const outsider = await registerAgent('Ver Outsider', OUTSIDER_EMAIL);
    ownerAgent = owner.agent;
    editorAgent = editor.agent;
    viewerAgent = viewer.agent;
    outsiderAgent = outsider.agent;
    ownerId = owner.userId;
    editorId = editor.userId;
    viewerId = viewer.userId;
    createdUserIds.push(ownerId, editorId, viewerId, outsider.userId);

    const pubRes = await ownerAgent.post('/api/workspaces').send({
      name: `Ver Public ${SUFFIX}`,
      visibility: 'PUBLIC',
      coverKey: 'design-pink',
    });
    expect(pubRes.status).toBe(201);
    publicWsId = pubRes.body.data.workspace.id;
    publicDocId = pubRes.body.data.workspace.primaryDocumentId;
    createdWorkspaceIds.push(publicWsId);

    const privRes = await ownerAgent.post('/api/workspaces').send({
      name: `Ver Private ${SUFFIX}`,
      visibility: 'PRIVATE',
      coverKey: 'alpha-sky',
    });
    expect(privRes.status).toBe(201);
    privateWsId = privRes.body.data.workspace.id;
    privateDocId = privRes.body.data.workspace.primaryDocumentId;
    createdWorkspaceIds.push(privateWsId);

    const otherRes = await outsiderAgent.post('/api/workspaces').send({
      name: `Ver Other ${SUFFIX}`,
      visibility: 'PRIVATE',
      coverKey: 'study-lavender',
    });
    expect(otherRes.status).toBe(201);
    otherWsId = otherRes.body.data.workspace.id;
    otherDocId = otherRes.body.data.workspace.primaryDocumentId;
    createdWorkspaceIds.push(otherWsId);

    const db = getPrismaClient();
    await db.workspaceMember.createMany({
      data: [
        { workspaceId: privateWsId, userId: editorId, role: 'EDITOR' },
        { workspaceId: privateWsId, userId: viewerId, role: 'VIEWER' },
      ],
    });
  }, 60_000);

  afterAll(async () => {
    setDefaultAssetStorage(null);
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

  it('enforces member-only version access (blocks signed-out & non-members even on PUBLIC), VIEWER read-only, IDOR, and archived 409', async () => {
    const manualRes = await ownerAgent
      .post(`/api/workspaces/${publicWsId}/documents/${publicDocId}/versions`)
      .send({ label: 'Public baseline' });
    expect(manualRes.status).toBe(201);
    const pubVerId = manualRes.body.data.version.id as string;

    // Signed-out visitor on PUBLIC board -> 401
    expect(
      (await request(app).get(`/api/workspaces/${publicWsId}/documents/${publicDocId}/versions`))
        .status,
    ).toBe(401);
    expect(
      (
        await request(app).get(
          `/api/workspaces/${publicWsId}/documents/${publicDocId}/versions/${pubVerId}`,
        )
      ).status,
    ).toBe(401);

    // Signed-in non-member on PUBLIC board -> 403
    expect(
      (await outsiderAgent.get(`/api/workspaces/${publicWsId}/documents/${publicDocId}/versions`))
        .status,
    ).toBe(403);

    // Signed-in non-member on PRIVATE board -> 404
    expect(
      (await outsiderAgent.get(`/api/workspaces/${privateWsId}/documents/${privateDocId}/versions`))
        .status,
    ).toBe(404);

    // VIEWER can list & preview, cannot create or restore
    const privVer = await editorAgent
      .post(`/api/workspaces/${privateWsId}/documents/${privateDocId}/versions`)
      .send({ label: 'Editor checkpoint' });
    expect(privVer.status).toBe(201);
    const privVerId = privVer.body.data.version.id as string;

    const viewerList = await viewerAgent.get(
      `/api/workspaces/${privateWsId}/documents/${privateDocId}/versions`,
    );
    expect(viewerList.status).toBe(200);
    expect(viewerList.body.data.versions[0]).not.toHaveProperty('snapshotJson');
    expect(viewerList.body.data.versions[0]).not.toHaveProperty('snapshot');

    expect(
      (
        await viewerAgent.get(
          `/api/workspaces/${privateWsId}/documents/${privateDocId}/versions/${privVerId}`,
        )
      ).status,
    ).toBe(200);

    expect(
      (
        await viewerAgent
          .post(`/api/workspaces/${privateWsId}/documents/${privateDocId}/versions`)
          .send({ label: 'Nope' })
      ).status,
    ).toBe(403);

    expect(
      (
        await viewerAgent
          .post(`/api/workspaces/${privateWsId}/documents/${privateDocId}/versions/${privVerId}/restore`)
          .send({ expectedRevision: 0 })
      ).status,
    ).toBe(403);

    // Cross-workspace / cross-document IDOR -> 404
    expect(
      (
        await outsiderAgent.get(
          `/api/workspaces/${otherWsId}/documents/${otherDocId}/versions/${privVerId}`,
        )
      ).status,
    ).toBe(404);

    // Archived workspace: read-only allowed, create & restore rejected 409
    const db = getPrismaClient();
    await db.workspace.update({ where: { id: publicWsId }, data: { isArchived: true } });
    try {
      expect(
        (await ownerAgent.get(`/api/workspaces/${publicWsId}/documents/${publicDocId}/versions`))
          .status,
      ).toBe(200);
      expect(
        (
          await ownerAgent
            .post(`/api/workspaces/${publicWsId}/documents/${publicDocId}/versions`)
            .send({ label: 'Archived write' })
        ).status,
      ).toBe(409);
      expect(
        (
          await ownerAgent
            .post(`/api/workspaces/${publicWsId}/documents/${publicDocId}/versions/${pubVerId}/restore`)
            .send({ expectedRevision: 0 })
        ).status,
      ).toBe(409);
    } finally {
      await db.workspace.update({ where: { id: publicWsId }, data: { isArchived: false } });
    }
  }, 120_000);

  it('triggers AUTO checkpoint strictly on revision 25, handles non-destructive restore & expectedRevision conflict', async () => {
    const base = `/api/workspaces/${privateWsId}/documents/${privateDocId}`;
    const objA = crypto.randomUUID();
    const objB = crypto.randomUUID();

    // Create objA -> rev 1
    const c1 = await ownerAgent.post(`${base}/ops`).send({
      clientBatchId: crypto.randomUUID(),
      baseRevision: 0,
      ops: [makeRectOp(privateDocId, objA, 20, 1)],
    });
    expect(c1.status).toBe(200);
    expect(c1.body.data.documentRevision).toBe(1);

    const v1Res = await ownerAgent.post(`${base}/versions`).send({ label: 'V1 with Rect A' });
    expect(v1Res.status).toBe(201);
    const v1Id = v1Res.body.data.version.id as string;

    // Move objA -> rev 2, create objB -> rev 3
    let rev = 1;
    let objAVersion = 1;
    const u1 = await editorAgent.post(`${base}/ops`).send({
      clientBatchId: crypto.randomUUID(),
      baseRevision: rev,
      ops: [{ kind: 'UPDATE', objectId: objA, baseVersion: objAVersion, patch: { x: 250 } }],
    });
    expect(u1.status).toBe(200);
    rev = u1.body.data.documentRevision;
    objAVersion = 2;

    const c2 = await editorAgent.post(`${base}/ops`).send({
      clientBatchId: crypto.randomUUID(),
      baseRevision: rev,
      ops: [makeRectOp(privateDocId, objB, 400, 2)],
    });
    expect(c2.status).toBe(200);
    rev = c2.body.data.documentRevision;

    // Apply edits up to rev 24 -> ZERO AUTO rows yet
    while (rev < 24) {
      const nextX = 250 + rev;
      const r = await ownerAgent.post(`${base}/ops`).send({
        clientBatchId: crypto.randomUUID(),
        baseRevision: rev,
        ops: [{ kind: 'UPDATE', objectId: objA, baseVersion: objAVersion, patch: { x: nextX } }],
      });
      expect(r.status).toBe(200);
      rev = r.body.data.documentRevision;
      objAVersion += 1;
    }

    const before25 = await ownerAgent.get(`${base}/versions`);
    expect(before25.body.data.versions.filter((v: { reason: string }) => v.reason === 'AUTO')).toHaveLength(0);

    // 25th accepted revision triggers EXACTLY 1 AUTO checkpoint
    const at25 = await ownerAgent.post(`${base}/ops`).send({
      clientBatchId: crypto.randomUUID(),
      baseRevision: rev,
      ops: [{ kind: 'UPDATE', objectId: objA, baseVersion: objAVersion, patch: { x: 999 } }],
    });
    expect(at25.status).toBe(200);
    expect(at25.body.data.documentRevision).toBe(25);
    rev = 25;

    const after25 = await ownerAgent.get(`${base}/versions`);
    const autos = after25.body.data.versions.filter((v: { reason: string }) => v.reason === 'AUTO');
    expect(autos).toHaveLength(1);
    expect(autos[0].revision).toBe(25);

    // Stale expectedRevision -> 409 VERSION_RESTORE_CONFLICT
    const stale = await ownerAgent
      .post(`${base}/versions/${v1Id}/restore`)
      .send({ expectedRevision: 10 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_RESTORE_CONFLICT');

    // Valid restore to V1 -> monotonic rev 26, PRE_RESTORE + RESTORE saved, objA ID preserved & x=20, objB tombstoned
    const restored = await ownerAgent
      .post(`${base}/versions/${v1Id}/restore`)
      .send({ expectedRevision: 25 });
    expect(restored.status).toBe(200);
    expect(restored.body.data.noOp).toBe(false);
    expect(restored.body.data.document.revision).toBe(26);
    expect(restored.body.data.preRestoreVersion.reason).toBe('PRE_RESTORE');
    expect(restored.body.data.restoredVersion.reason).toBe('RESTORE');
    expect(restored.body.data.objects).toHaveLength(1);
    expect(restored.body.data.objects[0].id).toBe(objA);
    expect(restored.body.data.objects[0].x).toBe(20);
    expect(restored.body.data.objects[0].version).toBeGreaterThan(objAVersion);

    // Repeat restore immediately -> clean no-op without bumping revision
    const noOpRes = await ownerAgent
      .post(`${base}/versions/${v1Id}/restore`)
      .send({ expectedRevision: 26 });
    expect(noOpRes.status).toBe(200);
    expect(noOpRes.body.data.noOp).toBe(true);
    expect(noOpRes.body.data.document.revision).toBe(26);

    // Re-restoring PRE_RESTORE round-trips back to x=999 with objB restored (rev 27)
    const preId = restored.body.data.preRestoreVersion.id as string;
    const undoRestore = await editorAgent
      .post(`${base}/versions/${preId}/restore`)
      .send({ expectedRevision: 26 });
    expect(undoRestore.status).toBe(200);
    expect(undoRestore.body.data.document.revision).toBe(27);
    const ids = undoRestore.body.data.objects.map((o: { id: string }) => o.id);
    expect(ids).toContain(objA);
    expect(ids).toContain(objB);
  }, 120_000);

  it('handles missing historical IMAGE assets strictly (409) and with skipMissingImages opt-in', async () => {
    const db = getPrismaClient();
    const wsRes = await ownerAgent.post('/api/workspaces').send({
      name: `Ver Img ${SUFFIX}`,
      visibility: 'PRIVATE',
      coverKey: 'mint-breeze',
    });
    const wsId = wsRes.body.data.workspace.id as string;
    const docId = wsRes.body.data.workspace.primaryDocumentId as string;
    createdWorkspaceIds.push(wsId);

    const upload = await ownerAgent
      .post(`/api/workspaces/${wsId}/assets`)
      .attach('file', TINY_PNG, { filename: 'tiny.png', contentType: 'image/png' });
    expect(upload.status).toBe(201);
    const assetId = upload.body.data.asset.id as string;

    const imgObjId = crypto.randomUUID();
    const rectObjId = crypto.randomUUID();
    const createRes = await ownerAgent
      .post(`/api/workspaces/${wsId}/documents/${docId}/ops`)
      .send({
        clientBatchId: crypto.randomUUID(),
        baseRevision: 0,
        ops: [
          makeRectOp(docId, rectObjId, 10, 1),
          {
            kind: 'CREATE',
            object: {
              id: imgObjId,
              documentId: docId,
              type: 'IMAGE',
              x: 100,
              y: 100,
              width: 120,
              height: 120,
              rotation: 0,
              zIndex: 2,
              props: { assetId, naturalWidth: 1, naturalHeight: 1, alt: 'Logo' },
              version: 1,
              deletedAt: null,
            },
          },
        ],
      });
    expect(createRes.status).toBe(200);

    const vWithImg = await ownerAgent
      .post(`/api/workspaces/${wsId}/documents/${docId}/versions`)
      .send({ label: 'With Logo' });
    expect(vWithImg.status).toBe(201);
    const verId = vWithImg.body.data.version.id as string;

    // Remove the canvas_object row and asset row to simulate historical asset deletion after GC.
    await db.canvasObject.delete({ where: { id: imgObjId } });
    await db.workspaceAsset.delete({ where: { id: assetId } });

    // Preview succeeds gracefully and reports missingAssetIds
    const preview = await ownerAgent.get(
      `/api/workspaces/${wsId}/documents/${docId}/versions/${verId}`,
    );
    expect(preview.status).toBe(200);
    expect(preview.body.data.missingAssetIds).toEqual([assetId]);

    // Default restore rejects 409 MISSING_VERSION_ASSETS
    const strictRestore = await ownerAgent
      .post(`/api/workspaces/${wsId}/documents/${docId}/versions/${verId}/restore`)
      .send({ expectedRevision: 1 });
    expect(strictRestore.status).toBe(409);
    expect(strictRestore.body.error.code).toBe('MISSING_VERSION_ASSETS');

    // Also modify rect so skipMissingImages actually has a diff to apply
    await ownerAgent.post(`/api/workspaces/${wsId}/documents/${docId}/ops`).send({
      clientBatchId: crypto.randomUUID(),
      baseRevision: 1,
      ops: [{ kind: 'UPDATE', objectId: rectObjId, baseVersion: 1, patch: { x: 500 } }],
    });

    // Opt-in skipMissingImages restores rect without creating dangling IMAGE row
    const optInRestore = await ownerAgent
      .post(`/api/workspaces/${wsId}/documents/${docId}/versions/${verId}/restore`)
      .send({ expectedRevision: 2, skipMissingImages: true });
    expect(optInRestore.status).toBe(200);
    expect(optInRestore.body.data.skippedMissingImageIds).toEqual([imgObjId]);
    expect(optInRestore.body.data.objects.map((o: { id: string }) => o.id)).toEqual([rectObjId]);
    expect(optInRestore.body.data.objects[0].x).toBe(10);
  }, 120_000);

  it('prunes oldest AUTO first at the 50-version cap and holds <= 50 rows under concurrent saves', async () => {
    const db = getPrismaClient();
    const wsRes = await ownerAgent.post('/api/workspaces').send({
      name: `Ver Cap ${SUFFIX}`,
      visibility: 'PRIVATE',
      coverKey: 'sunset-peach',
    });
    const wsId = wsRes.body.data.workspace.id as string;
    const docId = wsRes.body.data.workspace.primaryDocumentId as string;
    createdWorkspaceIds.push(wsId);

    const now = Date.now();
    await db.boardVersion.createMany({
      data: Array.from({ length: 49 }, (_, i) => ({
        documentId: docId,
        createdById: ownerId,
        revision: i,
        label: i < 5 ? `Old Auto ${i}` : `Manual ${i}`,
        reason: i < 5 ? 'AUTO' : 'MANUAL',
        objectCount: 0,
        snapshotJson: { schemaVersion: 1, gridEnabled: true, objects: [] },
        createdAt: new Date(now - (60 - i) * 60_000),
      })),
    });

    // Fire 4 concurrent manual saves against the 49-row board -> serialized cap strictly <= 50
    const results = await Promise.all(
      [1, 2, 3, 4].map((n) =>
        ownerAgent
          .post(`/api/workspaces/${wsId}/documents/${docId}/versions`)
          .send({ label: `Concurrent ${n}` }),
      ),
    );
    expect(results.every((r) => r.status === 201)).toBe(true);

    const count = await db.boardVersion.count({ where: { documentId: docId } });
    expect(count).toBe(50);

    const remainingAutos = await db.boardVersion.count({
      where: { documentId: docId, reason: 'AUTO' },
    });
    // Started with 5 old AUTO rows, inserted 4 manuals (total 53 -> prune 3 oldest AUTO -> 2 remain!)
    expect(remainingAutos).toBe(2);
  }, 120_000);

  it('serializes concurrent restore vs restore ([200, 409]), ops vs restore, and asset delete vs restore without deadlocks', async () => {
    const wsRes = await ownerAgent.post('/api/workspaces').send({
      name: `Ver Race ${SUFFIX}`,
      visibility: 'PRIVATE',
      coverKey: 'creative-ice',
    });
    const wsId = wsRes.body.data.workspace.id as string;
    const docId = wsRes.body.data.workspace.primaryDocumentId as string;
    createdWorkspaceIds.push(wsId);
    const base = `/api/workspaces/${wsId}/documents/${docId}`;

    const objId = crypto.randomUUID();
    await ownerAgent.post(`${base}/ops`).send({
      clientBatchId: crypto.randomUUID(),
      baseRevision: 0,
      ops: [makeRectOp(docId, objId, 10, 1)],
    });
    const v1 = await ownerAgent.post(`${base}/versions`).send({ label: 'Race V1' });
    const v1Id = v1.body.data.version.id as string;

    await ownerAgent.post(`${base}/ops`).send({
      clientBatchId: crypto.randomUUID(),
      baseRevision: 1,
      ops: [{ kind: 'UPDATE', objectId: objId, baseVersion: 1, patch: { x: 200 } }],
    });

    // Race 1: two concurrent restores with expectedRevision=2 -> strictly [200, 409]
    const [r1, r2] = await Promise.all([
      ownerAgent.post(`${base}/versions/${v1Id}/restore`).send({ expectedRevision: 2 }),
      ownerAgent.post(`${base}/versions/${v1Id}/restore`).send({ expectedRevision: 2 }),
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    // Race 2: concurrent ops UPDATE vs restore at rev 3 (restoring back to rev 2 where x=200)
    const vList = await ownerAgent.get(`${base}/versions`);
    const preRev2 = vList.body.data.versions.find(
      (v: { reason: string }) => v.reason === 'PRE_RESTORE',
    );
    expect(preRev2).toBeDefined();

    const [opsRace, restoreRace] = await Promise.all([
      ownerAgent.post(`${base}/ops`).send({
        clientBatchId: crypto.randomUUID(),
        baseRevision: 3,
        ops: [{ kind: 'UPDATE', objectId: objId, baseVersion: 3, patch: { x: 777 } }],
      }),
      ownerAgent
        .post(`${base}/versions/${preRev2.id}/restore`)
        .send({ expectedRevision: 3 }),
    ]);
    expect(opsRace.status).toBe(200);
    // Either restore won first (200, and ops saw VERSION_CONFLICT) or ops won first (200, restore saw 409)
    expect([200, 409]).toContain(restoreRace.status);
    if (restoreRace.status === 200) {
      expect(opsRace.body.data.rejected.length).toBeGreaterThanOrEqual(1);
    }

    // Race 3: concurrent DELETE /assets/:assetId vs POST /restore referencing that asset
    const db = getPrismaClient();
    const upload = await ownerAgent
      .post(`/api/workspaces/${wsId}/assets`)
      .attach('file', TINY_PNG, { filename: 'race.png', contentType: 'image/png' });
    expect(upload.status).toBe(201);
    const assetId = upload.body.data.asset.id as string;

    const snapBefore = await ownerAgent.get(`${base}`);
    const curRev = snapBefore.body.data.document.revision as number;
    const imgId = crypto.randomUUID();
    await ownerAgent.post(`${base}/ops`).send({
      clientBatchId: crypto.randomUUID(),
      baseRevision: curRev,
      ops: [
        {
          kind: 'CREATE',
          object: {
            id: imgId,
            documentId: docId,
            type: 'IMAGE',
            x: 10,
            y: 10,
            width: 100,
            height: 100,
            rotation: 0,
            zIndex: 5,
            props: { assetId, naturalWidth: 1, naturalHeight: 1 },
            version: 1,
            deletedAt: null,
          },
        },
      ],
    });
    const imgVer = await ownerAgent.post(`${base}/versions`).send({ label: 'With Race Img' });
    const imgVerId = imgVer.body.data.version.id as string;
    // Remove object row so DELETE /assets can race with POST /restore
    await db.canvasObject.delete({ where: { id: imgId } });

    const [delAsset, restImg] = await Promise.all([
      ownerAgent.delete(`/api/workspaces/${wsId}/assets/${assetId}`),
      ownerAgent
        .post(`${base}/versions/${imgVerId}/restore`)
        .send({ expectedRevision: curRev + 1 }),
    ]);

    expect([200, 409]).toContain(delAsset.status);
    expect([200, 409]).toContain(restImg.status);
    // Invariant: NEVER leave a restored IMAGE row pointing at a deleted asset!
    const liveImg = await db.canvasObject.findUnique({ where: { id: imgId } });
    const liveAsset = await db.workspaceAsset.findUnique({ where: { id: assetId } });
    if (liveImg && liveImg.deletedAt === null) {
      expect(liveAsset).not.toBeNull();
    }
  }, 120_000);
});
