import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  apiRateLimiter,
  createCommentRateLimiter,
  isCommentPath,
} from '../middleware/rateLimiter.js';
import { summarizeReactions } from '../services/comment.service.js';

describe('Phase 6E.2 comments unit tests', () => {
  it('summarizeReactions aggregates allowlisted emojis in canonical order and tracks reactedByMe', () => {
    const out = summarizeReactions(
      [
        { emoji: '👀', userId: 'u2' },
        { emoji: '👍', userId: 'u1' },
        { emoji: '👍', userId: 'u2' },
        { emoji: '🔥', userId: 'u3' }, // ignored: outside allowlist
        { emoji: '❤️', userId: 'u1' },
      ],
      'u1',
    );

    expect(out).toEqual([
      { emoji: '👍', count: 2, reactedByMe: true },
      { emoji: '❤️', count: 1, reactedByMe: true },
      { emoji: '👀', count: 1, reactedByMe: false },
    ]);
  });

  it('exempts comment paths from global apiRateLimiter and enforces commentRateLimiter', async () => {
    const wsId = '11111111-1111-4111-8111-111111111111';
    const docId = '22222222-2222-4222-8222-222222222222';
    const cId = '33333333-3333-4333-8333-333333333333';

    expect(isCommentPath(`/workspaces/${wsId}/documents/${docId}/comments`)).toBe(true);
    expect(isCommentPath(`/workspaces/${wsId}/documents/${docId}/comments/${cId}/reactions`)).toBe(
      true,
    );
    expect(isCommentPath(`/workspaces/${wsId}/documents/${docId}/ops`)).toBe(false);
    expect(isCommentPath(`/workspaces/${wsId}`)).toBe(false);

    const testApp = express();
    testApp.use('/api', apiRateLimiter);
    testApp.post(
      '/api/workspaces/:id/documents/:docId/comments',
      createCommentRateLimiter({ max: 2, windowMs: 60_000 }),
      (_req, res) => res.status(201).json({ ok: true }),
    );

    expect((await request(testApp).post(`/api/workspaces/${wsId}/documents/${docId}/comments`)).status).toBe(201);
    expect((await request(testApp).post(`/api/workspaces/${wsId}/documents/${docId}/comments`)).status).toBe(201);
    const blocked = await request(testApp).post(`/api/workspaces/${wsId}/documents/${docId}/comments`);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('COMMENT_RATE_LIMIT_EXCEEDED');
  });
});
