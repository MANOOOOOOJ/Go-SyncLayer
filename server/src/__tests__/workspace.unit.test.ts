import crypto from 'node:crypto';
import { exploreQuerySchema } from '@synclayer/shared';
import type { Request, Response } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as dbModule from '../config/db.js';
import { env } from '../config/env.js';
import { validateQuery } from '../middleware/validate.js';
import {
  acceptInvitationByToken,
  createWorkspaceInvitation,
  leaveWorkspace,
  removeWorkspaceMember,
  updateWorkspaceMemberRole,
} from '../services/invitation.service.js';
import { transferWorkspaceOwnership } from '../services/workspace.service.js';
import {
  generateInvitationToken,
  hashInvitationToken,
  hashRefreshToken,
  maskEmail,
} from '../utils/crypto.js';
import { createWorkspaceSlug } from '../utils/slug.js';

afterEach(() => {
  vi.restoreAllMocks();
});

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

  it('acquires workspaces FOR SHARE before child operations across all 5 invitation/member transactions and permits non-owner leave when archived', async () => {
    const wsId = crypto.randomUUID();
    const ownerId = crypto.randomUUID();
    const memberId = crypto.randomUUID();
    const inviteId = crypto.randomUUID();
    const rawToken = generateInvitationToken();

    const makeTx = (wsRows: Array<{ is_archived: boolean; owner_id: string }>) => {
      const trace: string[] = [];
      const tx = {
        $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
          const q = strings.join('?');
          if (q.includes('FROM "public"."workspaces"') && q.includes('FOR SHARE')) {
            trace.push('lock_ws_share');
            return wsRows;
          }
          if (q.includes('UPDATE "invitations"')) {
            trace.push('update_invite');
            return [{ id: inviteId }];
          }
          return [];
        }),
        workspaceMember: {
          findUnique: vi.fn(async () => {
            trace.push('read_member');
            return { id: 'm1', role: 'EDITOR', user: { name: 'Ed' } };
          }),
          update: vi.fn(async () => {
            trace.push('update_member');
            return {
              id: 'm1',
              workspaceId: wsId,
              userId: memberId,
              role: 'VIEWER',
              joinedAt: new Date(),
              lastSeenAt: null,
              user: { id: memberId, name: 'Ed', avatarUrl: null, jobTitle: null },
            };
          }),
          delete: vi.fn(async () => {
            trace.push('delete_member');
            return {};
          }),
          deleteMany: vi.fn(async () => {
            trace.push('delete_member_many');
            return { count: 1 };
          }),
          create: vi.fn(async () => {
            trace.push('create_member');
            return {};
          }),
        },
        invitation: {
          create: vi.fn(async () => {
            trace.push('create_invite');
            return {
              id: inviteId,
              workspaceId: wsId,
              inviteeEmail: null,
              role: 'EDITOR',
              maxUses: 5,
              usesCount: 0,
              expiresAt: new Date(Date.now() + 3600_000),
              revokedAt: null,
              acceptedAt: null,
              createdAt: new Date(),
            };
          }),
          findUnique: vi.fn(async () => {
            trace.push('read_invite_ro');
            return {
              id: inviteId,
              workspaceId: wsId,
              inviteeEmail: null,
              role: 'EDITOR',
              maxUses: 5,
              usesCount: 0,
              expiresAt: new Date(Date.now() + 3600_000),
              revokedAt: null,
              workspace: { id: wsId, name: 'WS', isArchived: false },
            };
          }),
        },
        activityLog: {
          create: vi.fn(async () => {
            trace.push('insert_activity');
            return {};
          }),
        },
        user: {
          findUnique: vi.fn(async () => null),
        },
      };
      return { tx, trace };
    };

    // 1. updateWorkspaceMemberRole: FOR SHARE first; rejects archived in-tx with zero child writes.
    let ctx = makeTx([{ is_archived: true, owner_id: ownerId }]);
    vi.spyOn(dbModule, 'getPrismaClient').mockReturnValue({
      $transaction: async (fn: (tx: typeof ctx.tx) => Promise<unknown>) => fn(ctx.tx),
    } as never);
    await expect(
      updateWorkspaceMemberRole(wsId, ownerId, memberId, 'VIEWER', false),
    ).rejects.toMatchObject({ statusCode: 409, code: 'WORKSPACE_ARCHIVED' });
    expect(ctx.trace).toEqual(['lock_ws_share']);

    // Stale ownerId after concurrent transfer -> 403 with zero writes.
    ctx = makeTx([{ is_archived: false, owner_id: memberId }]);
    await expect(
      updateWorkspaceMemberRole(wsId, ownerId, memberId, 'VIEWER', false),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    expect(ctx.trace).toEqual(['lock_ws_share']);

    // Active happy path locks parent first.
    ctx = makeTx([{ is_archived: false, owner_id: ownerId }]);
    await updateWorkspaceMemberRole(wsId, ownerId, memberId, 'VIEWER', false);
    expect(ctx.trace).toEqual(['lock_ws_share', 'read_member', 'update_member', 'insert_activity']);

    // 2. removeWorkspaceMember: FOR SHARE first; rejects archived in-tx.
    ctx = makeTx([{ is_archived: true, owner_id: ownerId }]);
    await expect(removeWorkspaceMember(wsId, ownerId, memberId, false)).rejects.toMatchObject({
      statusCode: 409,
      code: 'WORKSPACE_ARCHIVED',
    });
    expect(ctx.trace).toEqual(['lock_ws_share']);

    ctx = makeTx([{ is_archived: false, owner_id: ownerId }]);
    await removeWorkspaceMember(wsId, ownerId, memberId, false);
    expect(ctx.trace).toEqual(['lock_ws_share', 'read_member', 'delete_member', 'insert_activity']);

    // 3. leaveWorkspace: FOR SHARE first; ALLOWED on archived workspace for non-owner, blocked for owner.
    ctx = makeTx([{ is_archived: true, owner_id: ownerId }]);
    await leaveWorkspace(wsId, memberId, 'Ed', 'EDITOR');
    expect(ctx.trace).toEqual(['lock_ws_share', 'delete_member_many', 'insert_activity']);

    ctx = makeTx([{ is_archived: true, owner_id: memberId }]);
    await expect(leaveWorkspace(wsId, memberId, 'Ed', 'EDITOR')).rejects.toMatchObject({
      statusCode: 400,
      code: 'OWNER_MUST_TRANSFER',
    });
    expect(ctx.trace).toEqual(['lock_ws_share']);

    // 4. createWorkspaceInvitation: FOR SHARE first; rejects archived in-tx with zero writes.
    ctx = makeTx([{ is_archived: true, owner_id: ownerId }]);
    await expect(
      createWorkspaceInvitation(wsId, 'WS', ownerId, false, {
        role: 'EDITOR',
        maxUses: 3,
        expiresInHours: 24,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'WORKSPACE_ARCHIVED' });
    expect(ctx.trace).toEqual(['lock_ws_share']);

    ctx = makeTx([{ is_archived: false, owner_id: ownerId }]);
    await createWorkspaceInvitation(wsId, 'WS', ownerId, false, {
      role: 'EDITOR',
      maxUses: 3,
      expiresInHours: 24,
    });
    expect(ctx.trace).toEqual(['lock_ws_share', 'create_invite', 'insert_activity']);

    // 5. acceptInvitationByToken: read-only invite lookup -> FOR SHARE -> archived 410 / deleted 404 -> atomic update.
    if (env.isAuthConfigured) {
      ctx = makeTx([]);
      await expect(
        acceptInvitationByToken(rawToken, { id: memberId, email: 'e@synclayer-test.local', name: 'Ed' }),
      ).rejects.toMatchObject({ statusCode: 404, code: 'WORKSPACE_NOT_FOUND' });
      expect(ctx.trace).toEqual(['read_invite_ro', 'lock_ws_share']);

      ctx = makeTx([{ is_archived: true, owner_id: ownerId }]);
      await expect(
        acceptInvitationByToken(rawToken, { id: memberId, email: 'e@synclayer-test.local', name: 'Ed' }),
      ).rejects.toMatchObject({ statusCode: 410, code: 'WORKSPACE_ARCHIVED' });
      expect(ctx.trace).toEqual(['read_invite_ro', 'lock_ws_share']);

      ctx = makeTx([{ is_archived: false, owner_id: ownerId }]);
      const traceRef = ctx.trace;
      ctx.tx.workspaceMember.findUnique.mockImplementationOnce(async () => {
        traceRef.push('read_member');
        return null as never;
      });
      await acceptInvitationByToken(rawToken, {
        id: memberId,
        email: 'e@synclayer-test.local',
        name: 'Ed',
      });
      expect(ctx.trace).toEqual([
        'read_invite_ro',
        'lock_ws_share',
        'read_member',
        'update_invite',
        'create_member',
        'insert_activity',
      ]);
    }
  });

  it('acquires workspaces FOR UPDATE before reading or updating workspace_members in transferWorkspaceOwnership', async () => {
    const wsId = crypto.randomUUID();
    const ownerId = crypto.randomUUID();
    const targetId = crypto.randomUUID();

    const makeTransferTx = (wsRows: Array<{ owner_id: string; is_archived: boolean }>) => {
      const trace: string[] = [];
      const tx = {
        $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
          const q = strings.join('?');
          if (q.includes('FROM "public"."workspaces"') && q.includes('FOR UPDATE')) {
            trace.push('lock_ws_update');
            return wsRows;
          }
          return [];
        }),
        workspaceMember: {
          findUnique: vi.fn(async () => {
            trace.push('read_member');
            return { id: 'm2', user: { name: 'Target' } };
          }),
          update: vi.fn(async () => {
            trace.push('update_member');
            return {};
          }),
        },
        workspace: {
          update: vi.fn(async () => {
            trace.push('update_ws');
            return {};
          }),
        },
        activityLog: {
          create: vi.fn(async () => {
            trace.push('insert_activity');
            return {};
          }),
        },
      };
      return { tx, trace };
    };

    // Deleted workspace -> 404 before reading members.
    let ctx = makeTransferTx([]);
    vi.spyOn(dbModule, 'getPrismaClient').mockReturnValue({
      $transaction: async (fn: (tx: typeof ctx.tx) => Promise<unknown>) => fn(ctx.tx),
    } as never);
    await expect(transferWorkspaceOwnership(wsId, ownerId, targetId, false)).rejects.toMatchObject({
      statusCode: 404,
      code: 'WORKSPACE_NOT_FOUND',
    });
    expect(ctx.trace).toEqual(['lock_ws_update']);

    // Archived workspace -> 409 before reading members.
    ctx = makeTransferTx([{ owner_id: ownerId, is_archived: true }]);
    await expect(transferWorkspaceOwnership(wsId, ownerId, targetId, false)).rejects.toMatchObject({
      statusCode: 409,
      code: 'WORKSPACE_ARCHIVED',
    });
    expect(ctx.trace).toEqual(['lock_ws_update']);

    // Concurrent ownership transfer already changed owner_id -> 409 conflict.
    ctx = makeTransferTx([{ owner_id: targetId, is_archived: false }]);
    await expect(transferWorkspaceOwnership(wsId, ownerId, targetId, false)).rejects.toMatchObject({
      statusCode: 409,
      code: 'OWNERSHIP_TRANSFER_CONFLICT',
    });
    expect(ctx.trace).toEqual(['lock_ws_update']);

    // Happy path locks workspaces FOR UPDATE strictly before member reads/writes.
    ctx = makeTransferTx([{ owner_id: ownerId, is_archived: false }]);
    const mockFindDetail = vi.fn(async () => ({
      id: wsId,
      name: 'WS',
      slug: 'ws',
      description: null,
      coverKey: 'design-pink',
      coverUrl: null,
      visibility: 'PRIVATE',
      templateKey: null,
      ownerId: targetId,
      isArchived: false,
      createdAt: new Date(),
      updatedAt: new Date(),
      owner: { id: targetId, name: 'Target', avatarUrl: null, jobTitle: null },
      _count: { members: 2 },
      documents: [],
    }));
    vi.spyOn(dbModule, 'getPrismaClient').mockReturnValue({
      $transaction: async (fn: (tx: typeof ctx.tx) => Promise<unknown>) => fn(ctx.tx),
      workspace: { findUnique: mockFindDetail },
    } as never);
    await transferWorkspaceOwnership(wsId, ownerId, targetId, false);
    expect(ctx.trace).toEqual([
      'lock_ws_update',
      'read_member',
      'update_ws',
      'update_member',
      'update_member',
      'insert_activity',
    ]);
  });
});
