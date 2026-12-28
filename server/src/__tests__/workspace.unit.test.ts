import { exploreQuerySchema } from '@synclayer/shared';
import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { env } from '../config/env.js';
import { validateQuery } from '../middleware/validate.js';
import {
  generateInvitationToken,
  hashInvitationToken,
  hashRefreshToken,
  maskEmail,
} from '../utils/crypto.js';
import { createWorkspaceSlug } from '../utils/slug.js';

describe('Phase 5 workspace & invitation unit tests', () => {
  it('generates clean, unique URL-safe slugs', () => {
    const slugA = createWorkspaceSlug('Design Lab — Q1!');
    const slugB = createWorkspaceSlug('Design Lab — Q1!');
    expect(slugA).toMatch(/^design-lab-q1-[0-9a-f]{8}$/);
    expect(slugA).not.toBe(slugB);
    expect(createWorkspaceSlug('   ')).toMatch(/^workspace-[0-9a-f]{8}$/);
  });

  it('masks invitee emails without exposing full local or domain names', () => {
    expect(maskEmail('diya@example.com')).toBe('d***@e***.com');
    expect(maskEmail('a@b.co')).toBe('a***@b***.co');
  });

  it('domain-separates invitation token HMAC digests from refresh token digests', () => {
    const raw = generateInvitationToken();
    expect(raw.length).toBeGreaterThanOrEqual(40);
    if (!env.isAuthConfigured) return;

    expect(hashInvitationToken(raw)).not.toBe(hashRefreshToken(raw));
    expect(hashInvitationToken(raw)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('validates Express 5 query params onto res.locals without mutating req.query', () => {
    const req = { query: { q: ' design ', page: '2', limit: '10', sort: 'members' } } as unknown as Request;
    const res = { locals: {} } as unknown as Response;
    const next = vi.fn();

    const middleware = validateQuery(exploreQuerySchema);
    middleware(req, res, next);

    expect(next).toHaveBeenCalledWith();
    expect(res.locals.validatedQuery).toEqual({
      q: 'design',
      page: 2,
      limit: 10,
      sort: 'members',
    });
  });
});
