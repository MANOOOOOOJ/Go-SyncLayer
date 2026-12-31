import crypto from 'node:crypto';
import express from 'express';
import multer from 'multer';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { errorHandler } from '../middleware/errorHandler.js';
import {
  apiRateLimiter,
  createAssetDownloadRateLimiter,
  createAssetUploadRateLimiter,
  isAssetPath,
} from '../middleware/rateLimiter.js';
import { createUploadConcurrencyLimiter } from '../middleware/uploadConcurrency.js';
import { signAccessToken } from '../utils/tokens.js';
import { ACCESS_COOKIE_NAME } from '../utils/cookies.js';
import {
  cleanupStorageKeysBestEffort,
  deleteWorkspaceAsset,
  requireConfiguredStorage,
  uploadWorkspaceAsset,
} from '../services/asset.service.js';
import { applyCanvasOpsBatch } from '../services/document.service.js';
import {
  assertValidStorageKey,
  buildAssetStorageKey,
  setAssetStorage,
} from '../storage/assetStorage.js';
import { InMemoryAssetStorage } from '../storage/inMemoryAssetStorage.js';
import {
  formatSafeContentDisposition,
  sanitizeOriginalFilename,
  validateImageBuffer,
} from '../utils/imageValidation.js';
import * as dbModule from '../config/db.js';
import * as loggerModule from '../utils/logger.js';

function makePng(width: number, height: number, truncateIend = false): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 6; // RGBA
  const ihdr = Buffer.concat([
    Buffer.from([0, 0, 0, 13]),
    Buffer.from('IHDR', 'ascii'),
    ihdrData,
    Buffer.alloc(4), // CRC placeholder
  ]);
  const iend = Buffer.concat([
    Buffer.from([0, 0, 0, 0]),
    Buffer.from('IEND', 'ascii'),
    Buffer.alloc(4),
  ]);
  return truncateIend ? Buffer.concat([sig, ihdr]) : Buffer.concat([sig, ihdr, iend]);
}

function makeJpeg(width: number, height: number, sofMarker = 0xc0, includeEoi = true): Buffer {
  const soi = Buffer.from([0xff, 0xd8]);
  const sof = Buffer.alloc(11);
  sof[0] = 0xff;
  sof[1] = sofMarker;
  sof.writeUInt16BE(9, 2); // segLen
  sof[4] = 8; // precision
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  sof[9] = 3; // components
  sof[10] = 1;
  const eoi = includeEoi ? Buffer.from([0xff, 0xd9]) : Buffer.alloc(0);
  return Buffer.concat([soi, sof, eoi]);
}

function makeWebpVp8x(width: number, height: number, badRiffSize = false): Buffer {
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(badRiffSize ? 999 : buf.length - 8, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  buf.writeUInt32LE(10, 16);
  const w = width - 1;
  const h = height - 1;
  buf[24] = w & 0xff;
  buf[25] = (w >> 8) & 0xff;
  buf[26] = (w >> 16) & 0xff;
  buf[27] = h & 0xff;
  buf[28] = (h >> 8) & 0xff;
  buf[29] = (h >> 16) & 0xff;
  return buf;
}

function makeWebpVp8l(width: number, height: number): Buffer {
  const buf = Buffer.alloc(25);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(buf.length - 8, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8L', 12, 'ascii');
  buf.writeUInt32LE(5, 16);
  buf[20] = 0x2f;
  const wm1 = width - 1;
  const hm1 = height - 1;
  buf[21] = wm1 & 0xff;
  buf[22] = ((wm1 >> 8) & 0x3f) | ((hm1 & 0x03) << 6);
  buf[23] = (hm1 >> 2) & 0xff;
  buf[24] = (hm1 >> 10) & 0x0f;
  return buf;
}

function makeWebpVp8(width: number, height: number): Buffer {
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(buf.length - 8, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8 ', 12, 'ascii');
  buf.writeUInt32LE(10, 16);
  buf[20] = 0x00; // keyframe
  buf[23] = 0x9d;
  buf[24] = 0x01;
  buf[25] = 0x2a;
  buf.writeUInt16LE(width, 26);
  buf.writeUInt16LE(height, 28);
  return buf;
}

describe('Phase 6E.3 asset validation, storage, concurrency & mocked-DB service tests', () => {
  afterEach(() => {
    setAssetStorage(undefined);
    vi.restoreAllMocks();
  });

  it('validates PNG, JPEG, and WebP structures and rejects SVG, GIF, HTML, MIME spoof, truncated & >4096px', () => {
    expect(validateImageBuffer(makePng(320, 240), 'image/png')).toEqual({
      mimeType: 'image/png',
      width: 320,
      height: 240,
      byteSize: makePng(320, 240).length,
    });
    expect(validateImageBuffer(makeJpeg(640, 480), 'image/jpg').mimeType).toBe('image/jpeg');
    expect(validateImageBuffer(makeWebpVp8x(800, 600), 'image/webp')).toMatchObject({
      mimeType: 'image/webp',
      width: 800,
      height: 600,
    });
    expect(validateImageBuffer(makeWebpVp8l(128, 64), 'image/webp')).toMatchObject({
      width: 128,
      height: 64,
    });
    expect(validateImageBuffer(makeWebpVp8(512, 256), 'image/webp')).toMatchObject({
      width: 512,
      height: 256,
    });

    // Rejections
    expect(() => validateImageBuffer(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'image/svg+xml')).toThrow();
    expect(() => validateImageBuffer(Buffer.from('<!doctype html><html></html>'), 'text/html')).toThrow();
    expect(() => validateImageBuffer(Buffer.from('GIF89a\x01\x00\x01\x00'), 'image/gif')).toThrow();
    expect(() => validateImageBuffer(makePng(100, 100), 'image/jpeg')).toThrow(/Content-Type/);
    expect(() => validateImageBuffer(makePng(100, 100, true), 'image/png')).toThrow(/IEND/);
    expect(() => validateImageBuffer(makeJpeg(100, 100, 0xc0, false), 'image/jpeg')).toThrow(/EOI/);
    expect(() => validateImageBuffer(makeJpeg(100, 100, 0xc3, true), 'image/jpeg')).toThrow(/Unsupported JPEG/);
    expect(() => validateImageBuffer(makeWebpVp8x(100, 100, true), 'image/webp')).toThrow(/RIFF/);
    expect(() => validateImageBuffer(makePng(5000, 100), 'image/png')).toThrow(/dimensions/);
    expect(() => validateImageBuffer(Buffer.alloc(5 * 1024 * 1024 + 1), 'image/png')).toThrow(/5 MB/);
  });

  it('sanitizes filenames, prevents path traversal, and validates strict storage keys', () => {
    const wsId = crypto.randomUUID();
    const assetId = crypto.randomUUID();
    const key = buildAssetStorageKey(wsId, assetId, 'image/png');
    expect(key).toBe(`workspaces/${wsId}/assets/${assetId}.png`);

    expect(() => assertValidStorageKey('../../etc/passwd')).toThrow();
    expect(() => assertValidStorageKey(`workspaces/${wsId}/assets/evil.svg`)).toThrow();
    expect(() => assertValidStorageKey(`workspaces\\${wsId}\\assets\\${assetId}.png`)).toThrow();

    expect(sanitizeOriginalFilename('../../secret/my\r\n"file".png')).toBe('my_file.png'.replace('_', ''));
    expect(formatSafeContentDisposition('cat\r\nphoto.png')).not.toContain('\r');
    expect(formatSafeContentDisposition('cat\r\nphoto.png')).not.toContain('\n');
  });

  it('enforces upload concurrency limit (429), MulterError mapping (413/400), and asset rate limiters', async () => {
    const limiter = createUploadConcurrencyLimiter(1);
    const app = express();
    const upload = multer({
      storage: multer.memoryStorage(),
      limits: { fileSize: 16, files: 1 },
    }).single('file');

    let releaseFirst: (() => void) | null = null;
    let markEnteredFirst: (() => void) | null = null;
    const enteredFirst = new Promise<void>((resolve) => {
      markEnteredFirst = resolve;
    });
    app.post('/upload-hold', limiter.middleware, (_req, res) => {
      markEnteredFirst?.();
      releaseFirst = () => res.status(200).json({ ok: true });
    });
    app.post('/upload-multer', upload, (_req, res) => res.status(200).json({ ok: true }));
    app.use(errorHandler);

    // Start first request holding the single slot
    const firstReq = request(app).post('/upload-hold').then((r) => r);
    await enteredFirst;
    expect(limiter.getActiveCount()).toBe(1);

    // Second request immediately gets 429 before Multer buffers bytes
    const second = await request(app).post('/upload-hold');
    expect(second.status).toBe(429);
    expect(second.headers['retry-after']).toBe('2');
    expect(second.body.error.code).toBe('UPLOAD_CAPACITY_EXCEEDED');

    releaseFirst!();
    expect((await firstReq).status).toBe(200);
    await new Promise((r) => setTimeout(r, 20));
    expect(limiter.getActiveCount()).toBe(0);

    // Oversized multipart triggers MulterError -> 413 PAYLOAD_TOO_LARGE
    const tooBig = await request(app)
      .post('/upload-multer')
      .attach('file', Buffer.alloc(64), { filename: 'big.png', contentType: 'image/png' });
    expect(tooBig.status).toBe(413);
    expect(tooBig.body.error.code).toBe('PAYLOAD_TOO_LARGE');

    // Rate limiter exemption check
    const wsId = crypto.randomUUID();
    const assetId = crypto.randomUUID();
    expect(isAssetPath(`/workspaces/${wsId}/assets`)).toBe(true);
    expect(isAssetPath(`/workspaces/${wsId}/assets/${assetId}`)).toBe(true);
    expect(isAssetPath(`/workspaces/${wsId}/documents/${assetId}/ops`)).toBe(false);

    const rlApp = express();
    rlApp.use('/api', apiRateLimiter);
    rlApp.post('/api/workspaces/:id/assets', createAssetUploadRateLimiter({ max: 1 }), (_req, res) =>
      res.status(201).json({ ok: true }),
    );
    rlApp.get('/api/workspaces/:id/assets/:assetId', createAssetDownloadRateLimiter({ max: 1 }), (_req, res) =>
      res.status(200).json({ ok: true }),
    );
    expect((await request(rlApp).post(`/api/workspaces/${wsId}/assets`)).status).toBe(201);
    expect((await request(rlApp).post(`/api/workspaces/${wsId}/assets`)).status).toBe(429);
    expect((await request(rlApp).get(`/api/workspaces/${wsId}/assets/${assetId}`)).status).toBe(200);
    expect((await request(rlApp).get(`/api/workspaces/${wsId}/assets/${assetId}`)).status).toBe(429);
  });

  it('returns 503 when R2 is unconfigured, handles R2 failure, and runs compensating delete on DB failure (mocked DB)', async () => {
    setAssetStorage(null);
    expect(() => requireConfiguredStorage()).toThrow(/not configured/);

    const mem = new InMemoryAssetStorage();
    setAssetStorage(mem);

    const wsId = crypto.randomUUID();
    const userId = crypto.randomUUID();
    const png = makePng(100, 80);

    // 1. Storage upload failure -> 502 STORAGE_UPLOAD_FAILED, zero DB insert called
    const createSpy = vi.fn();
    vi.spyOn(dbModule, 'getPrismaClient').mockReturnValue({
      workspaceAsset: { create: createSpy },
    } as never);
    mem.failNextUpload = new Error('R2 timeout');
    await expect(
      uploadWorkspaceAsset(wsId, userId, false, {
        buffer: png,
        mimetype: 'image/png',
        originalname: 'shot.png',
      }),
    ).rejects.toMatchObject({ statusCode: 502, code: 'STORAGE_UPLOAD_FAILED' });
    expect(createSpy).not.toHaveBeenCalled();
    expect(mem.size).toBe(0);

    // 2. DB failure after successful storage upload -> compensating delete leaves zero orphans
    createSpy.mockRejectedValueOnce(new Error('DB write failure'));
    await expect(
      uploadWorkspaceAsset(wsId, userId, false, {
        buffer: png,
        mimetype: 'image/png',
        originalname: 'shot.png',
      }),
    ).rejects.toThrow('DB write failure');
    expect(mem.size).toBe(0);
    expect(mem.deletedKeys).toHaveLength(1);

    // 3. Best-effort cleanup logs structured ASSET_ORPHAN_CLEANUP_FAILED when R2 delete fails
    const errLogSpy = vi.spyOn(loggerModule.logger, 'error').mockImplementation(() => {});
    const orphanKey = buildAssetStorageKey(wsId, crypto.randomUUID(), 'image/png');
    mem.failDeleteKeys.add(orphanKey);
    const cleanupRes = await cleanupStorageKeysBestEffort(wsId, [orphanKey], mem);
    expect(cleanupRes.failedKeys).toEqual([orphanKey]);
    expect(errLogSpy).toHaveBeenCalledWith(
      'ASSET_ORPHAN_CLEANUP_FAILED',
      expect.objectContaining({ workspaceId: wsId, failedKeyCount: 1, failedKeys: [orphanKey] }),
    );
  });

  it('rejects DELETE with 409 ASSET_IN_USE when referenced (FOR UPDATE), and rejects CREATE/UPDATE/RESTORE missing/foreign assets (mocked DB)', async () => {
    const mem = new InMemoryAssetStorage();
    setAssetStorage(mem);

    const wsId = crypto.randomUUID();
    const docId = crypto.randomUUID();
    const actorId = crypto.randomUUID();
    const assetId = crypto.randomUUID();
    const foreignAssetId = crypto.randomUUID();
    const storageKey = buildAssetStorageKey(wsId, assetId, 'image/png');
    await mem.upload({ key: storageKey, body: makePng(64, 64), contentType: 'image/png' });

    const sqlCalls: string[] = [];
    const mockTxDelete = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        const q = strings.join('?');
        sqlCalls.push(q);
        if (q.includes('FROM "public"."workspaces"') && q.includes('FOR SHARE')) {
          return [{ is_archived: false }];
        }
        if (q.includes('FOR UPDATE')) return [{ id: assetId, storage_key: storageKey }];
        // Simulate referenced tombstone or active canvas_objects row
        return [{ found: 1 }];
      }),
      workspaceAsset: { delete: vi.fn() },
    };
    vi.spyOn(dbModule, 'getPrismaClient').mockReturnValue({
      $transaction: async (fn: (tx: typeof mockTxDelete) => Promise<unknown>) => fn(mockTxDelete),
    } as never);

    await expect(deleteWorkspaceAsset(wsId, assetId, false)).rejects.toMatchObject({
      statusCode: 409,
      code: 'ASSET_IN_USE',
    });
    expect(mockTxDelete.workspaceAsset.delete).not.toHaveBeenCalled();
    expect(await mem.exists(storageKey)).toBe(true);
    expect(sqlCalls[0]).toContain('FROM "public"."workspaces"');
    expect(sqlCalls[0]).toContain('FOR SHARE');
    expect(sqlCalls[1]).toContain('workspace_assets');
    expect(sqlCalls[1]).toContain('FOR UPDATE');

    // In-tx archive or deleted workspace rejects BEFORE locking workspace_assets or deleting storage.
    const archSql: string[] = [];
    const mockTxArch = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        const q = strings.join('?');
        archSql.push(q);
        return [{ is_archived: true }];
      }),
      workspaceAsset: { delete: vi.fn() },
    };
    vi.spyOn(dbModule, 'getPrismaClient').mockReturnValue({
      $transaction: async (fn: (tx: typeof mockTxArch) => Promise<unknown>) => fn(mockTxArch),
    } as never);
    await expect(deleteWorkspaceAsset(wsId, assetId, false)).rejects.toMatchObject({
      statusCode: 409,
      code: 'WORKSPACE_ARCHIVED',
    });
    expect(archSql).toHaveLength(1);
    expect(archSql[0]).toContain('FOR SHARE');
    expect(mockTxArch.workspaceAsset.delete).not.toHaveBeenCalled();
    expect(await mem.exists(storageKey)).toBe(true);

    const missingSql: string[] = [];
    const mockTxMissing = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        missingSql.push(strings.join('?'));
        return [];
      }),
      workspaceAsset: { delete: vi.fn() },
    };
    vi.spyOn(dbModule, 'getPrismaClient').mockReturnValue({
      $transaction: async (fn: (tx: typeof mockTxMissing) => Promise<unknown>) => fn(mockTxMissing),
    } as never);
    await expect(deleteWorkspaceAsset(wsId, assetId, false)).rejects.toMatchObject({
      statusCode: 404,
      code: 'WORKSPACE_NOT_FOUND',
    });
    expect(missingSql).toHaveLength(1);
    expect(missingSql[0]).toContain('FOR SHARE');
    expect(mockTxMissing.workspaceAsset.delete).not.toHaveBeenCalled();

    vi.spyOn(dbModule, 'getPrismaClient').mockReturnValue({
      $transaction: async (fn: (tx: typeof mockTxDelete) => Promise<unknown>) => fn(mockTxDelete),
    } as never);

    // Mocked applyCanvasOpsBatch: CREATE, UPDATE, and RESTORE must lock `FOR SHARE` and reject foreign/missing assetId
    const imgObjId = crypto.randomUUID();
    const deletedImgObjId = crypto.randomUUID();
    const opsSql: string[] = [];
    const mockTxOps = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        const q = strings.join('?');
        opsSql.push(q);
        if (q.includes('FROM "public"."workspaces"')) return [{ is_archived: false }];
        if (q.includes('canvas_documents')) return [{ id: docId, title: 'Main Board', revision: 3 }];
        if (q.includes('canvas_op_batches')) return [];
        if (q.includes('FOR SHARE')) return []; // Neither foreignAssetId nor missing assetId exists in wsId!
        return [];
      }),
      $executeRaw: vi.fn(),
      canvasObject: {
        findMany: vi.fn(async () => [
          {
            id: imgObjId,
            type: 'IMAGE',
            propsJson: { assetId: foreignAssetId, naturalWidth: 100, naturalHeight: 100 },
          },
          {
            id: deletedImgObjId,
            type: 'IMAGE',
            propsJson: { assetId: foreignAssetId, naturalWidth: 100, naturalHeight: 100 },
          },
        ]),
        findUnique: vi.fn(async () => null),
        findFirst: vi.fn(async ({ where }: { where: { id: string } }) => {
          if (where.id === imgObjId) {
            return {
              id: imgObjId,
              documentId: docId,
              type: 'IMAGE',
              x: 0,
              y: 0,
              width: 100,
              height: 100,
              rotation: 0,
              zIndex: 1,
              propsJson: { assetId: foreignAssetId, naturalWidth: 100, naturalHeight: 100 },
              version: 1,
              revision: 3,
              createdById: actorId,
              updatedById: actorId,
              deletedAt: null,
              createdAt: new Date(),
              updatedAt: new Date(),
            };
          }
          return {
            id: deletedImgObjId,
            documentId: docId,
            type: 'IMAGE',
            x: 0,
            y: 0,
            width: 100,
            height: 100,
            rotation: 0,
            zIndex: 2,
            propsJson: { assetId: foreignAssetId, naturalWidth: 100, naturalHeight: 100 },
            version: 2,
            revision: 3,
            createdById: actorId,
            updatedById: actorId,
            deletedAt: new Date(),
            createdAt: new Date(),
            updatedAt: new Date(),
          };
        }),
        create: vi.fn(),
        updateMany: vi.fn(),
      },
      activityLog: { create: vi.fn() },
    };
    vi.spyOn(dbModule, 'getPrismaClient').mockReturnValue({
      $transaction: async (fn: (tx: typeof mockTxOps) => Promise<unknown>) => fn(mockTxOps),
      $executeRaw: vi.fn(async () => 0),
    } as never);

    const createObjId = crypto.randomUUID();
    const res = await applyCanvasOpsBatch(wsId, docId, actorId, false, {
      clientBatchId: crypto.randomUUID(),
      baseRevision: 3,
      ops: [
        {
          kind: 'CREATE',
          object: {
            id: createObjId,
            documentId: docId,
            type: 'IMAGE',
            x: 10,
            y: 10,
            width: 100,
            height: 100,
            rotation: 0,
            zIndex: 3,
            props: { assetId: foreignAssetId, naturalWidth: 100, naturalHeight: 100 },
            version: 1,
            deletedAt: null,
          },
        },
        {
          kind: 'UPDATE',
          objectId: imgObjId,
          baseVersion: 1,
          patch: { x: 50 },
        },
        {
          kind: 'RESTORE',
          objectId: deletedImgObjId,
          baseVersion: 2,
        },
      ],
    });

    expect(res.documentRevision).toBe(3); // Zero accepted ops -> revision unchanged
    expect(res.appliedObjects).toHaveLength(0);
    expect(res.rejected.map((r) => r.reason)).toEqual([
      'ASSET_NOT_FOUND',
      'ASSET_NOT_FOUND',
      'ASSET_NOT_FOUND',
    ]);
    expect(opsSql.some((q) => q.includes('canvas_documents') && q.includes('FOR UPDATE'))).toBe(true);
    expect(opsSql.some((q) => q.includes('workspace_assets') && q.includes('ORDER BY "id" ASC') && q.includes('FOR SHARE'))).toBe(true);
  });

  it('enforces asset route HTTP authorization, headers, archive lock, unconfigured 503, and cross-workspace 404 (mocked DB + InMemoryAssetStorage)', async () => {
    const app = createApp();
    const wsA = crypto.randomUUID();
    const wsB = crypto.randomUUID();
    const assetA = crypto.randomUUID();
    const userId = crypto.randomUUID();
    const sessionId = crypto.randomUUID();
    const keyA = buildAssetStorageKey(wsA, assetA, 'image/png');
    const png = makePng(64, 48);

    const mem = new InMemoryAssetStorage();
    await mem.upload({ key: keyA, body: png, contentType: 'image/png' });

    let activeRole: 'OWNER' | 'VIEWER' = 'OWNER';
    let isArchived = false;

    const mockDb = {
      session: {
        findFirst: vi.fn(async () => ({
          id: sessionId,
          userId,
          user: {
            id: userId,
            email: 'asset-test@synclayer-test.local',
            name: 'Asset Tester',
            avatarUrl: null,
            bio: null,
            jobTitle: null,
            planTier: 'FREE',
            createdAt: new Date(),
          },
        })),
      },
      workspace: {
        findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({
          id: where.id,
          name: 'Test WS',
          slug: 'test-ws',
          description: null,
          coverKey: 'design-pink',
          coverUrl: null,
          visibility: 'PRIVATE',
          templateKey: null,
          ownerId: userId,
          isArchived,
          createdAt: new Date(),
          updatedAt: new Date(),
          members: where.id === wsA ? [{ role: activeRole }] : [],
        })),
      },
      workspaceAsset: {
        findFirst: vi.fn(async ({ where }: { where: { id: string; workspaceId: string } }) =>
          where.id === assetA && where.workspaceId === wsA
            ? {
                storageKey: keyA,
                mimeType: 'image/png',
                byteSize: png.length,
                originalName: 'diagram.png',
              }
            : null,
        ),
      },
    };
    vi.spyOn(dbModule, 'getPrismaClient').mockReturnValue(mockDb as never);

    const token = signAccessToken({ userId, sessionId });
    const cookie = `${ACCESS_COOKIE_NAME}=${token}`;

    // 1. Unauthenticated upload -> 401
    expect(
      (
        await request(app)
          .post(`/api/workspaces/${wsA}/assets`)
          .attach('file', png, { filename: 'diagram.png', contentType: 'image/png' })
      ).status,
    ).toBe(401);

    // 2. VIEWER cannot upload -> 403
    activeRole = 'VIEWER';
    setAssetStorage(mem);
    expect(
      (
        await request(app)
          .post(`/api/workspaces/${wsA}/assets`)
          .set('Cookie', cookie)
          .attach('file', png, { filename: 'diagram.png', contentType: 'image/png' })
      ).status,
    ).toBe(403);

    // 3. OWNER on archived workspace -> 409 WORKSPACE_ARCHIVED
    activeRole = 'OWNER';
    isArchived = true;
    const archRes = await request(app)
      .post(`/api/workspaces/${wsA}/assets`)
      .set('Cookie', cookie)
      .attach('file', png, { filename: 'diagram.png', contentType: 'image/png' });
    expect(archRes.status).toBe(409);
    expect(archRes.body.error.code).toBe('WORKSPACE_ARCHIVED');

    // 4. Unconfigured R2 -> 503 STORAGE_NOT_CONFIGURED (before buffering)
    isArchived = false;
    setAssetStorage(null);
    const unconfRes = await request(app)
      .post(`/api/workspaces/${wsA}/assets`)
      .set('Cookie', cookie)
      .attach('file', png, { filename: 'diagram.png', contentType: 'image/png' });
    expect(unconfRes.status).toBe(503);
    expect(unconfRes.body.error.code).toBe('STORAGE_NOT_CONFIGURED');

    // 5. Cross-workspace GET -> 404 (outsider)
    setAssetStorage(mem);
    expect(
      (await request(app).get(`/api/workspaces/${wsB}/assets/${assetA}`).set('Cookie', cookie))
        .status,
    ).toBe(404);

    // 6. Authorized GET streams image with hardened headers
    const getRes = await request(app)
      .get(`/api/workspaces/${wsA}/assets/${assetA}`)
      .set('Cookie', cookie);
    expect(getRes.status).toBe(200);
    expect(getRes.headers['content-type']).toMatch(/^image\/png/);
    expect(getRes.headers['x-content-type-options']).toBe('nosniff');
    expect(getRes.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
    expect(getRes.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(getRes.headers['cache-control']).toBe('private, max-age=3600');
    expect(getRes.headers['vary']).toContain('Origin');
    expect(getRes.headers['vary']).toContain('Cookie');
  });

  it('never queries workspace_assets for pre-migration CREATE IMAGE, forged RECT UPDATE assetId, invalid IMAGE props, or non-IMAGE ops (mocked DB)', async () => {
    const wsId = crypto.randomUUID();
    const docId = crypto.randomUUID();
    const actorId = crypto.randomUUID();
    const rectId = crypto.randomUUID();
    const createRectId = crypto.randomUUID();
    const createImgId = crypto.randomUUID();
    const badImgId = crypto.randomUUID();
    const forgedAssetId = crypto.randomUUID();

    const makeRectRow = () => ({
      id: rectId,
      documentId: docId,
      type: 'RECT',
      x: 10,
      y: 20,
      width: 120,
      height: 80,
      rotation: 0,
      zIndex: 1,
      propsJson: { stroke: '#7C3AED', fill: '#EDE9FE', strokeWidth: 2 },
      version: 1,
      revision: 2,
      createdById: actorId,
      updatedById: actorId,
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    let docRevision = 2;
    const opsSql: string[] = [];
    const mockTx = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        const q = strings.join('?');
        opsSql.push(q);
        if (q.includes('FROM "public"."workspaces"')) return [{ is_archived: false }];
        if (q.includes('canvas_documents')) {
          return [{ id: docId, title: 'Main Board', revision: docRevision }];
        }
        if (q.includes('canvas_op_batches')) return [];
        if (q.includes('workspace_assets')) {
          throw new Error('42P01: relation "public.workspace_assets" does not exist');
        }
        return [];
      }),
      $executeRaw: vi.fn(async (strings: TemplateStringsArray) => {
        const q = strings.join('?');
        if (q.includes('UPDATE "public"."canvas_documents"')) {
          docRevision += 1;
        }
        return 1;
      }),
      canvasObject: {
        findMany: vi.fn(async () => [
          {
            id: rectId,
            type: 'RECT',
            propsJson: { stroke: '#7C3AED', fill: '#EDE9FE', strokeWidth: 2 },
          },
        ]),
        findUnique: vi.fn(async () => null),
        findFirst: vi.fn(async ({ where }: { where: { id: string } }) =>
          where.id === rectId ? makeRectRow() : null,
        ),
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          ...data,
          deletedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        })),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      activityLog: { create: vi.fn(async () => ({})) },
    };
    vi.spyOn(dbModule, 'getPrismaClient').mockReturnValue({
      $transaction: async (fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx),
    } as never);

    // 1. Pre-migration mode (storage === null): CREATE IMAGE, forged RECT UPDATE assetId, invalid IMAGE props -> ZERO workspace_assets queries, rev unchanged!
    setAssetStorage(null);
    const rejectedBatch = await applyCanvasOpsBatch(wsId, docId, actorId, false, {
      clientBatchId: crypto.randomUUID(),
      baseRevision: 2,
      ops: [
        {
          kind: 'CREATE',
          object: {
            id: createImgId,
            documentId: docId,
            type: 'IMAGE',
            x: 0,
            y: 0,
            width: 200,
            height: 150,
            rotation: 0,
            zIndex: 2,
            props: { assetId: forgedAssetId, naturalWidth: 200, naturalHeight: 150 },
            version: 1,
            deletedAt: null,
          },
        },
        {
          kind: 'UPDATE',
          objectId: rectId,
          baseVersion: 1,
          patch: {
            props: {
              assetId: forgedAssetId,
              naturalWidth: 100,
              naturalHeight: 100,
            },
          },
        },
        {
          kind: 'CREATE',
          object: {
            id: badImgId,
            documentId: docId,
            type: 'IMAGE',
            x: 0,
            y: 0,
            width: 100,
            height: 100,
            rotation: 0,
            zIndex: 3,
            // invalid props (extra base64 field / wrong shape)
            props: {
              assetId: 'not-a-uuid',
              naturalWidth: 100,
              naturalHeight: 100,
            } as never,
            version: 1,
            deletedAt: null,
          },
        },
      ],
    });

    expect(rejectedBatch.documentRevision).toBe(2);
    expect(rejectedBatch.appliedObjects).toHaveLength(0);
    expect(rejectedBatch.rejected.map((r) => r.reason)).toEqual([
      'INVALID_OP',
      'TYPE_MISMATCH',
      'TYPE_MISMATCH',
    ]);
    expect(mockTx.canvasObject.create).not.toHaveBeenCalled();
    expect(mockTx.canvasObject.updateMany).not.toHaveBeenCalled();
    expect(opsSql.some((q) => q.includes('workspace_assets'))).toBe(false);

    // 2. Non-IMAGE CREATE succeeds cleanly with zero workspace_assets query even when storage is null
    opsSql.length = 0;
    const validRectBatch = await applyCanvasOpsBatch(wsId, docId, actorId, false, {
      clientBatchId: crypto.randomUUID(),
      baseRevision: 2,
      ops: [
        {
          kind: 'CREATE',
          object: {
            id: createRectId,
            documentId: docId,
            type: 'RECT',
            x: 40,
            y: 60,
            width: 160,
            height: 100,
            rotation: 0,
            zIndex: 4,
            props: { stroke: '#7C3AED', fill: '#EDE9FE', strokeWidth: 2 },
            version: 1,
            deletedAt: null,
          },
        },
      ],
    });
    expect(validRectBatch.documentRevision).toBe(3);
    expect(validRectBatch.appliedObjects).toHaveLength(1);
    expect(validRectBatch.rejected).toHaveLength(0);
    expect(opsSql.some((q) => q.includes('workspace_assets'))).toBe(false);

    // 3. Even when storage IS configured, forged RECT UPDATE with assetId & invalid IMAGE CREATE never hit workspace_assets!
    setAssetStorage(new InMemoryAssetStorage());
    opsSql.length = 0;
    const forgedWhenConfigured = await applyCanvasOpsBatch(wsId, docId, actorId, false, {
      clientBatchId: crypto.randomUUID(),
      baseRevision: 3,
      ops: [
        {
          kind: 'UPDATE',
          objectId: rectId,
          baseVersion: 1,
          patch: {
            props: {
              assetId: forgedAssetId,
              naturalWidth: 100,
              naturalHeight: 100,
            },
          },
        },
        {
          kind: 'CREATE',
          object: {
            id: crypto.randomUUID(),
            documentId: docId,
            type: 'IMAGE',
            x: 0,
            y: 0,
            width: 100,
            height: 100,
            rotation: 0,
            zIndex: 5,
            props: { assetId: 'not-a-uuid', naturalWidth: 100, naturalHeight: 100 } as never,
            version: 1,
            deletedAt: null,
          },
        },
      ],
    });
    expect(forgedWhenConfigured.documentRevision).toBe(3);
    expect(forgedWhenConfigured.rejected.map((r) => r.reason)).toEqual([
      'TYPE_MISMATCH',
      'TYPE_MISMATCH',
    ]);
    expect(opsSql.some((q) => q.includes('workspace_assets'))).toBe(false);
  });
});
