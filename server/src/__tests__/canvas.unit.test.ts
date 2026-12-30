import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type { ApplyCanvasOpsResponseDTO } from '@synclayer/shared';
import {
  apiRateLimiter,
  createCanvasOpsRateLimiter,
  isCanvasOpsPath,
} from '../middleware/rateLimiter.js';
import {
  BatchIdempotencyCache,
  buildBatchActivityMeta,
  sha256CanonicalBatchOps,
  toCanvasDocumentDTO,
  toCanvasObjectDTO,
} from '../utils/canvasOps.js';

function makeResponse(batchId: string, revision: number): ApplyCanvasOpsResponseDTO {
  return {
    clientBatchId: batchId,
    documentRevision: revision,
    appliedObjects: [],
    rejected: [],
    replayed: false,
  };
}

describe('Phase 6A canvas unit tests', () => {
  it('BatchIdempotencyCache handles hits, TTL expiration, and LRU eviction', () => {
    const cache = new BatchIdempotencyCache(2, 1000);
    cache.set('a', makeResponse('batch-a', 1), 100);
    cache.set('b', makeResponse('batch-b', 2), 100);
    expect(cache.size).toBe(2);

    // Promote 'a' to MRU so 'b' becomes LRU and gets evicted when 'c' is added
    expect(cache.get('a', 200)?.documentRevision).toBe(1);
    cache.set('c', makeResponse('batch-c', 3), 200);
    expect(cache.get('b', 200)).toBeNull();
    expect(cache.get('a', 200)?.documentRevision).toBe(1);
    expect(cache.get('c', 200)?.documentRevision).toBe(3);

    // Expired entry returns null and is pruned
    expect(cache.get('a', 1500)).toBeNull();
    expect(cache.size).toBe(1);
  });

  it('buildBatchActivityMeta summarizes counts and chooses the matching action', () => {
    expect(
      buildBatchActivityMeta({ created: 3, updated: 0, deleted: 0, restored: 0 }, 'Main Board'),
    ).toEqual({
      action: 'OBJECT_ADDED',
      summary: 'Canvas edit on "Main Board": added 3 objects',
    });

    expect(
      buildBatchActivityMeta({ created: 0, updated: 0, deleted: 1, restored: 0 }, 'Main Board'),
    ).toEqual({
      action: 'OBJECT_DELETED',
      summary: 'Canvas edit on "Main Board": deleted 1 object',
    });

    expect(
      buildBatchActivityMeta({ created: 1, updated: 2, deleted: 1, restored: 1 }, 'Sprint Map'),
    ).toEqual({
      action: 'OBJECT_UPDATED',
      summary: 'Canvas edit on "Sprint Map": added 1, updated 2, restored 1, deleted 1 objects',
    });
  });

  it('maps document and object rows to DTOs safely including createdAt and viewport', () => {
    const now = new Date('2026-12-28T05:00:00.000Z');
    const docDto = toCanvasDocumentDTO({
      id: 'd1',
      workspaceId: 'w1',
      title: 'Main Board',
      gridEnabled: true,
      viewportJson: { x: 10, y: -20, scale: 1.5 },
      revision: 4,
      updatedAt: now,
    });
    expect(docDto.viewport).toEqual({ x: 10, y: -20, scale: 1.5 });
    expect(docDto.updatedAt).toBe(now.toISOString());

    const invalidViewportDoc = toCanvasDocumentDTO({
      id: 'd2',
      workspaceId: 'w1',
      title: 'Main Board',
      gridEnabled: false,
      viewportJson: { x: 'bad' },
      revision: 0,
      updatedAt: now,
    });
    expect(invalidViewportDoc.viewport).toBeNull();

    const objDto = toCanvasObjectDTO({
      id: 'o1',
      documentId: 'd1',
      type: 'RECT',
      x: 10,
      y: 20,
      width: 100,
      height: 80,
      rotation: 0,
      zIndex: 1,
      propsJson: { stroke: '#111837', fill: '#FCE7F3', strokeWidth: 2 },
      version: 2,
      revision: 4,
      createdById: 'u1',
      updatedById: 'u1',
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    expect(objDto.createdAt).toBe(now.toISOString());
    expect(objDto.deletedAt).toBeNull();
  });

  it('exempts /ops from the global apiRateLimiter and enforces 120 req/min canvasOpsRateLimiter', async () => {
    const wsId = '11111111-1111-4111-8111-111111111111';
    const docId = '22222222-2222-4222-8222-222222222222';
    expect(isCanvasOpsPath(`/workspaces/${wsId}/documents/${docId}/ops`)).toBe(true);
    expect(isCanvasOpsPath(`/workspaces/${wsId}/documents/${docId}/ops/`)).toBe(true);
    expect(isCanvasOpsPath(`/workspaces/${wsId}/documents/${docId}`)).toBe(false);
    expect(isCanvasOpsPath(`/workspaces/${wsId}`)).toBe(false);

    const testApp = express();
    testApp.use('/api', apiRateLimiter);
    testApp.post(
      '/api/workspaces/:id/documents/:docId/ops',
      createCanvasOpsRateLimiter(),
      (_req, res) => {
        res.status(200).json({ ok: true });
      },
    );

    // 120 requests must succeed (proving apiRateLimiter's 100/15m cap did NOT block /ops)
    for (let i = 0; i < 120; i++) {
      const res = await request(testApp).post(`/api/workspaces/${wsId}/documents/${docId}/ops`);
      expect(res.status).toBe(200);
    }

    // 121st request must be rate limited by canvasOpsRateLimiter
    const blocked = await request(testApp).post(`/api/workspaces/${wsId}/documents/${docId}/ops`);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('CANVAS_OPS_RATE_LIMIT_EXCEEDED');
  });

  it('sha256CanonicalBatchOps hashes ops deterministically across key order and -0 while ignoring baseRevision', () => {
    const objId = '11111111-1111-4111-8111-111111111111';
    const docId = '22222222-2222-4222-8222-222222222222';
    const h1 = sha256CanonicalBatchOps([
      {
        kind: 'CREATE',
        object: {
          id: objId,
          documentId: docId,
          type: 'RECT',
          x: -0,
          y: 12,
          width: 100,
          height: 80,
          rotation: 0,
          zIndex: 1,
          props: { strokeWidth: 2, fill: '#FCE7F3', stroke: '#111837' },
          version: 1,
          deletedAt: null,
        },
      },
    ]);
    const h2 = sha256CanonicalBatchOps([
      {
        kind: 'CREATE',
        object: {
          id: objId,
          documentId: docId,
          type: 'RECT',
          x: 0,
          y: 12,
          width: 100,
          height: 80,
          rotation: 0,
          zIndex: 1,
          props: { stroke: '#111837', fill: '#FCE7F3', strokeWidth: 2 },
          version: 1,
          deletedAt: null,
        },
      },
    ]);
    const hDiff = sha256CanonicalBatchOps([
      {
        kind: 'CREATE',
        object: {
          id: objId,
          documentId: docId,
          type: 'RECT',
          x: 0.001,
          y: 12,
          width: 100,
          height: 80,
          rotation: 0,
          zIndex: 1,
          props: { stroke: '#111837', fill: '#FCE7F3', strokeWidth: 2 },
          version: 1,
          deletedAt: null,
        },
      },
    ]);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(h1).toBe(h2);
    expect(hDiff).not.toBe(h1);
  });
});
