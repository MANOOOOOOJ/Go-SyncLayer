import {
  INVITE_LIMITS,
  type InvitationCreatedDTO,
  type InvitationDTO,
  type InvitationPreviewDTO,
  type InvitationPreviewStatus,
  type InvitationRole,
  type WorkspaceMemberDTO,
  type WorkspaceRole,
} from '@synclayer/shared';
import type { Prisma } from '../generated/prisma/client.js';
import { getPrismaClient } from '../config/db.js';
import { assertWorkspaceNotArchived } from '../middleware/workspaceAuth.js';
import { AppError } from '../utils/AppError.js';
import {
  generateInvitationToken,
  hashInvitationToken,
  maskEmail,
} from '../utils/crypto.js';

const TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 } as const;

/**
 * Level 1 lock helper enforcing `workspaces -> child rows` DAG across member & invitation writes.
 */
async function lockWorkspaceForShare(
  tx: Prisma.TransactionClient,
  workspaceId: string,
): Promise<{ is_archived: boolean; owner_id: string }> {
  const locked = await tx.$queryRaw<Array<{ is_archived: boolean; owner_id: string }>>`
    SELECT "is_archived", "owner_id"
    FROM "public"."workspaces"
    WHERE "id" = ${workspaceId}::uuid
    FOR SHARE
  `;
  const ws = locked[0];
  if (!ws) {
    throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
  }
  return ws;
}

function toInvitationDTO(row: {
  id: string;
  workspaceId: string;
  inviteeEmail: string | null;
  role: InvitationRole;
  maxUses: number | null;
  usesCount: number;
  expiresAt: Date;
  revokedAt: Date | null;
  acceptedAt: Date | null;
  createdAt: Date;
}): InvitationDTO {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    inviteeEmail: row.inviteeEmail,
    role: row.role,
    maxUses: row.maxUses,
    usesCount: row.usesCount,
    expiresAt: row.expiresAt.toISOString(),
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    acceptedAt: row.acceptedAt ? row.acceptedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

// ---------- Members ----------

export async function listWorkspaceMembers(workspaceId: string): Promise<WorkspaceMemberDTO[]> {
  const db = getPrismaClient();
  const rows = await db.workspaceMember.findMany({
    where: { workspaceId },
    orderBy: [{ role: 'asc' }, { joinedAt: 'asc' }],
    select: {
      id: true,
      workspaceId: true,
      userId: true,
      role: true,
      joinedAt: true,
      lastSeenAt: true,
      user: {
        select: { id: true, name: true, avatarUrl: true, jobTitle: true },
      },
    },
  });

  return rows.map((row) => ({
    id: row.id,
    workspaceId: row.workspaceId,
    userId: row.userId,
    role: row.role as WorkspaceRole,
    joinedAt: row.joinedAt.toISOString(),
    lastSeenAt: row.lastSeenAt ? row.lastSeenAt.toISOString() : null,
    user: row.user,
  }));
}

export async function updateWorkspaceMemberRole(
  workspaceId: string,
  ownerId: string,
  targetUserId: string,
  nextRole: 'EDITOR' | 'VIEWER',
  isArchived: boolean,
): Promise<WorkspaceMemberDTO> {
  assertWorkspaceNotArchived({ isArchived });

  if (targetUserId === ownerId) {
    throw new AppError(
      400,
      'CANNOT_MODIFY_OWNER',
      'Use ownership transfer to change the workspace owner.',
    );
  }

  const db = getPrismaClient();
  const updated = await db.$transaction(async (tx) => {
    const ws = await lockWorkspaceForShare(tx, workspaceId);
    assertWorkspaceNotArchived({ isArchived: ws.is_archived });
    if (ws.owner_id !== ownerId) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'You do not have permission to perform this action on this workspace.',
      );
    }

    const existing = await tx.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: targetUserId } },
      select: { id: true, role: true, user: { select: { name: true } } },
    });

    if (!existing) {
      throw new AppError(404, 'MEMBER_NOT_FOUND', 'Workspace member not found.');
    }
    if (existing.role === 'OWNER') {
      throw new AppError(400, 'CANNOT_MODIFY_OWNER', 'Cannot change the role of the owner.');
    }

    const row = await tx.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId, userId: targetUserId } },
      data: { role: nextRole },
      select: {
        id: true,
        workspaceId: true,
        userId: true,
        role: true,
        joinedAt: true,
        lastSeenAt: true,
        user: { select: { id: true, name: true, avatarUrl: true, jobTitle: true } },
      },
    });

    await tx.activityLog.create({
      data: {
        workspaceId,
        actorId: ownerId,
        action: 'MEMBER_ROLE_CHANGED',
        entityType: 'member',
        entityId: targetUserId,
        summary: `Changed ${existing.user.name}'s role to ${nextRole}`,
      },
    });

    return row;
  }, TX_OPTIONS);

  return {
    id: updated.id,
    workspaceId: updated.workspaceId,
    userId: updated.userId,
    role: updated.role as WorkspaceRole,
    joinedAt: updated.joinedAt.toISOString(),
    lastSeenAt: updated.lastSeenAt ? updated.lastSeenAt.toISOString() : null,
    user: updated.user,
  };
}

export async function removeWorkspaceMember(
  workspaceId: string,
  ownerId: string,
  targetUserId: string,
  isArchived: boolean,
): Promise<void> {
  assertWorkspaceNotArchived({ isArchived });

  if (targetUserId === ownerId) {
    throw new AppError(400, 'CANNOT_REMOVE_OWNER', 'Cannot remove the workspace owner.');
  }

  const db = getPrismaClient();
  await db.$transaction(async (tx) => {
    const ws = await lockWorkspaceForShare(tx, workspaceId);
    assertWorkspaceNotArchived({ isArchived: ws.is_archived });
    if (ws.owner_id !== ownerId) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'You do not have permission to perform this action on this workspace.',
      );
    }

    const existing = await tx.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: targetUserId } },
      select: { id: true, role: true, user: { select: { name: true } } },
    });

    if (!existing) {
      throw new AppError(404, 'MEMBER_NOT_FOUND', 'Workspace member not found.');
    }
    if (existing.role === 'OWNER') {
      throw new AppError(400, 'CANNOT_REMOVE_OWNER', 'Cannot remove the workspace owner.');
    }

    await tx.workspaceMember.delete({ where: { id: existing.id } });
    await tx.activityLog.create({
      data: {
        workspaceId,
        actorId: ownerId,
        action: 'MEMBER_LEFT',
        entityType: 'member',
        entityId: targetUserId,
        summary: `Removed ${existing.user.name} from the workspace`,
      },
    });
  }, TX_OPTIONS);
}

export async function leaveWorkspace(
  workspaceId: string,
  userId: string,
  userName: string,
  role: WorkspaceRole,
): Promise<void> {
  if (role === 'OWNER') {
    throw new AppError(
      400,
      'OWNER_MUST_TRANSFER',
      'Owners must transfer ownership or delete the workspace before leaving.',
    );
  }

  const db = getPrismaClient();
  await db.$transaction(async (tx) => {
    // Non-owner members may leave even when the workspace is archived; still lock parent first.
    const ws = await lockWorkspaceForShare(tx, workspaceId);
    if (ws.owner_id === userId) {
      throw new AppError(
        400,
        'OWNER_MUST_TRANSFER',
        'Owners must transfer ownership or delete the workspace before leaving.',
      );
    }

    const deleted = await tx.workspaceMember.deleteMany({
      where: { workspaceId, userId, role: { not: 'OWNER' } },
    });
    if (deleted.count !== 1) {
      throw new AppError(404, 'MEMBER_NOT_FOUND', 'Membership not found.');
    }

    await tx.activityLog.create({
      data: {
        workspaceId,
        actorId: userId,
        action: 'MEMBER_LEFT',
        entityType: 'member',
        entityId: userId,
        summary: `${userName} left the workspace`,
      },
    });
  }, TX_OPTIONS);
}

// ---------- Invitations ----------

export async function listWorkspaceInvitations(workspaceId: string): Promise<InvitationDTO[]> {
  const db = getPrismaClient();
  const rows = await db.invitation.findMany({
    where: { workspaceId },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      workspaceId: true,
      inviteeEmail: true,
      role: true,
      maxUses: true,
      usesCount: true,
      expiresAt: true,
      revokedAt: true,
      acceptedAt: true,
      createdAt: true,
    },
  });
  return rows.map(toInvitationDTO);
}

export async function createWorkspaceInvitation(
  workspaceId: string,
  workspaceName: string,
  invitedById: string,
  isArchived: boolean,
  input: {
    inviteeEmail?: string;
    role: InvitationRole;
    maxUses?: number;
    expiresInHours: number;
  },
): Promise<InvitationCreatedDTO> {
  assertWorkspaceNotArchived({ isArchived });

  const db = getPrismaClient();
  const rawToken = generateInvitationToken();
  const tokenHash = hashInvitationToken(rawToken);
  const expiresAt = new Date(
    Date.now() + Math.min(input.expiresInHours, INVITE_LIMITS.MAX_EXPIRY_HOURS) * 60 * 60 * 1000,
  );
  const maxUses = input.inviteeEmail
    ? 1
    : Math.min(input.maxUses ?? INVITE_LIMITS.DEFAULT_LINK_MAX_USES, INVITE_LIMITS.MAX_USES_CAP);

  const row = await db.$transaction(async (tx) => {
    const ws = await lockWorkspaceForShare(tx, workspaceId);
    assertWorkspaceNotArchived({ isArchived: ws.is_archived });

    const invite = await tx.invitation.create({
      data: {
        workspaceId,
        invitedById,
        inviteeEmail: input.inviteeEmail ?? null,
        role: input.role,
        tokenHash,
        maxUses,
        expiresAt,
      },
      select: {
        id: true,
        workspaceId: true,
        inviteeEmail: true,
        role: true,
        maxUses: true,
        usesCount: true,
        expiresAt: true,
        revokedAt: true,
        acceptedAt: true,
        createdAt: true,
      },
    });

    await tx.activityLog.create({
      data: {
        workspaceId,
        actorId: invitedById,
        action: 'INVITATION_CREATED',
        entityType: 'invitation',
        entityId: invite.id,
        summary: input.inviteeEmail
          ? `Created an email invitation (${input.role})`
          : `Created a shareable invite link (${input.role})`,
      },
    });

    // Silently deliver in-app notification if target account exists (never reveals existence in API response).
    if (input.inviteeEmail) {
      const targetUser = await tx.user.findUnique({
        where: { email: input.inviteeEmail },
        select: { id: true },
      });
      if (targetUser) {
        await tx.notification.create({
          data: {
            userId: targetUser.id,
            type: 'WORKSPACE_INVITE',
            title: `Invitation to ${workspaceName}`,
            body: `You were invited to join "${workspaceName}" as ${input.role}.`,
            linkPath: '/notifications',
          },
        });
      }
    }

    return invite;
  }, TX_OPTIONS);

  // Fragment format keeps raw token out of URL paths, query strings, server access logs, and Referer headers.
  return {
    invitation: toInvitationDTO(row),
    rawToken,
    invitePath: `/invite#token=${rawToken}`,
  };
}

export async function revokeWorkspaceInvitation(
  workspaceId: string,
  inviteId: string,
): Promise<void> {
  const db = getPrismaClient();
  const updated = await db.invitation.updateMany({
    where: { id: inviteId, workspaceId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (updated.count !== 1) {
    throw new AppError(404, 'INVITATION_NOT_FOUND', 'Active invitation not found.');
  }
}

export async function previewInvitationByToken(rawToken: string): Promise<InvitationPreviewDTO> {
  const db = getPrismaClient();
  const tokenHash = hashInvitationToken(rawToken);
  const now = new Date();

  const row = await db.invitation.findUnique({
    where: { tokenHash },
    select: {
      inviteeEmail: true,
      role: true,
      maxUses: true,
      usesCount: true,
      expiresAt: true,
      revokedAt: true,
      workspace: {
        select: {
          name: true,
          description: true,
          coverKey: true,
          visibility: true,
          isArchived: true,
        },
      },
    },
  });

  if (!row) {
    throw new AppError(404, 'INVITATION_NOT_FOUND', 'Invitation not found or invalid.');
  }

  let status: InvitationPreviewStatus = 'VALID';
  if (row.workspace.isArchived) status = 'ARCHIVED';
  else if (row.revokedAt) status = 'REVOKED';
  else if (row.expiresAt <= now) status = 'EXPIRED';
  else if (row.maxUses !== null && row.usesCount >= row.maxUses) status = 'EXHAUSTED';

  return {
    workspaceName: row.workspace.name,
    workspaceDescription: row.workspace.description,
    coverKey: row.workspace.coverKey,
    visibility: row.workspace.visibility,
    role: row.role,
    requiresEmailMatch: Boolean(row.inviteeEmail),
    maskedEmail: row.inviteeEmail ? maskEmail(row.inviteeEmail) : null,
    expiresAt: row.expiresAt.toISOString(),
    status,
  };
}

/**
 * Accepts an invitation atomically:
 * - Conditional SQL `UPDATE ... WHERE uses_count < max_uses RETURNING id` prevents concurrent overuse.
 * - Membership creation & activity log run in the SAME transaction, so any failure rolls back `uses_count`.
 * - Already-member calls return idempotently without consuming a use.
 */
export async function acceptInvitationByToken(
  rawToken: string,
  user: { id: string; email: string; name: string },
): Promise<{ workspaceId: string; role: WorkspaceRole; alreadyMember: boolean }> {
  const db = getPrismaClient();
  const tokenHash = hashInvitationToken(rawToken);
  const now = new Date();

  return db.$transaction(async (tx) => {
    const invite = await tx.invitation.findUnique({
      where: { tokenHash },
      select: {
        id: true,
        workspaceId: true,
        inviteeEmail: true,
        role: true,
        maxUses: true,
        usesCount: true,
        expiresAt: true,
        revokedAt: true,
        workspace: { select: { id: true, name: true, isArchived: true } },
      },
    });

    if (!invite) {
      throw new AppError(404, 'INVITATION_NOT_FOUND', 'Invitation not found or invalid.');
    }

    // Lock parent workspace FOR SHARE before rechecking archive state or mutating child rows.
    const ws = await lockWorkspaceForShare(tx, invite.workspaceId);
    if (ws.is_archived) {
      throw new AppError(410, 'WORKSPACE_ARCHIVED', 'This workspace has been archived.');
    }
    if (invite.revokedAt) {
      throw new AppError(410, 'INVITATION_REVOKED', 'This invitation has been revoked.');
    }
    if (invite.expiresAt <= now) {
      throw new AppError(410, 'INVITATION_EXPIRED', 'This invitation has expired.');
    }
    if (invite.inviteeEmail && invite.inviteeEmail.toLowerCase() !== user.email.toLowerCase()) {
      throw new AppError(
        403,
        'INVITATION_EMAIL_MISMATCH',
        'This invitation is restricted to a different email address.',
      );
    }

    const existingMember = await tx.workspaceMember.findUnique({
      where: {
        workspaceId_userId: { workspaceId: invite.workspaceId, userId: user.id },
      },
      select: { role: true },
    });

    if (existingMember) {
      return {
        workspaceId: invite.workspaceId,
        role: existingMember.role as WorkspaceRole,
        alreadyMember: true,
      };
    }

    // Atomic column-comparison increment ensures concurrent accepts can never exceed max_uses.
    const claimed = await tx.$queryRaw<Array<{ id: string }>>`
      UPDATE "invitations"
      SET "uses_count" = "uses_count" + 1,
          "accepted_at" = NOW()
      WHERE "id" = ${invite.id}::uuid
        AND "revoked_at" IS NULL
        AND "expires_at" > NOW()
        AND ("max_uses" IS NULL OR "uses_count" < "max_uses")
      RETURNING "id"
    `;

    if (claimed.length !== 1) {
      throw new AppError(410, 'INVITATION_EXHAUSTED', 'This invitation has reached its usage limit.');
    }

    // If either insert below fails, the enclosing transaction rolls back the uses_count increment too.
    await tx.workspaceMember.create({
      data: {
        workspaceId: invite.workspaceId,
        userId: user.id,
        role: invite.role,
      },
    });

    await tx.activityLog.create({
      data: {
        workspaceId: invite.workspaceId,
        actorId: user.id,
        action: 'MEMBER_JOINED',
        entityType: 'member',
        entityId: user.id,
        summary: `${user.name} joined "${invite.workspace.name}" as ${invite.role}`,
      },
    });

    return {
      workspaceId: invite.workspaceId,
      role: invite.role as WorkspaceRole,
      alreadyMember: false,
    };
  }, TX_OPTIONS);
}
