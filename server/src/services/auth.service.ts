import crypto from 'node:crypto';
import type { SessionDTO, UserDTO } from '@synclayer/shared';
import { getPrismaClient } from '../config/db.js';
import { env } from '../config/env.js';
import type { Prisma } from '../generated/prisma/client.js';
import { disconnectRevokedUser } from '../socket/realtimeBus.js';
import { AppError } from '../utils/AppError.js';
import {
  assertAuthSecretsConfigured,
  generateRefreshToken,
  hashPassword,
  hashRefreshToken,
  verifyPassword,
  verifyPasswordConstantTime,
} from '../utils/crypto.js';
import { signAccessToken } from '../utils/tokens.js';

// Explicit projection guarantees passwordHash is never selected or returned in any DTO.
export const USER_SELF_SELECT = {
  id: true,
  email: true,
  name: true,
  avatarUrl: true,
  bio: true,
  jobTitle: true,
  planTier: true,
  createdAt: true,
} satisfies Prisma.UserSelect;

type SelectedUserRow = Prisma.UserGetPayload<{ select: typeof USER_SELF_SELECT }>;

export function toUserDTO(row: SelectedUserRow): UserDTO {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    avatarUrl: row.avatarUrl,
    bio: row.bio,
    jobTitle: row.jobTitle,
    planTier: row.planTier,
    createdAt: row.createdAt.toISOString(),
  };
}

export interface SessionClientMeta {
  userAgent?: string | null;
  ipAddress?: string | null;
}

export interface IssuedAuthTokens {
  user: UserDTO;
  accessToken: string;
  refreshToken: string;
  refreshExpiresAt: Date;
}

function computeRefreshExpiry(): Date {
  return new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);
}

function sanitizeMetaString(value: string | null | undefined, maxLen: number): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLen) : null;
}

export async function registerUser(
  input: { name: string; email: string; password: string },
  meta: SessionClientMeta,
): Promise<IssuedAuthTokens> {
  assertAuthSecretsConfigured();
  const db = getPrismaClient();

  const existing = await db.user.findUnique({
    where: { email: input.email },
    select: { id: true },
  });
  if (existing) {
    throw new AppError(409, 'EMAIL_IN_USE', 'An account with this email already exists.');
  }

  const passwordHash = await hashPassword(input.password);
  const refreshToken = generateRefreshToken();
  const refreshTokenHash = hashRefreshToken(refreshToken);
  const refreshExpiresAt = computeRefreshExpiry();
  const familyId = crypto.randomUUID();
  const now = new Date();

  let created: { user: SelectedUserRow; sessionId: string };
  try {
    created = await db.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          name: input.name,
          email: input.email,
          passwordHash,
        },
        select: USER_SELF_SELECT,
      });

      const session = await tx.session.create({
        data: {
          userId: user.id,
          familyId,
          tokenHash: refreshTokenHash,
          userAgent: sanitizeMetaString(meta.userAgent, 512),
          ipAddress: sanitizeMetaString(meta.ipAddress, 64),
          lastUsedAt: now,
          expiresAt: refreshExpiresAt,
        },
        select: { id: true },
      });

      return { user, sessionId: session.id };
    },
    { maxWait: 10_000, timeout: 15_000 },
  );
  } catch (error) {
    // Handle concurrent duplicate registration race on unique email constraint.
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: string }).code === 'P2002'
    ) {
      throw new AppError(409, 'EMAIL_IN_USE', 'An account with this email already exists.');
    }
    throw error;
  }

  const accessToken = signAccessToken({ userId: created.user.id, sessionId: created.sessionId });
  return {
    user: toUserDTO(created.user),
    accessToken,
    refreshToken,
    refreshExpiresAt,
  };
}

export async function loginUser(
  input: { email: string; password: string },
  meta: SessionClientMeta,
): Promise<IssuedAuthTokens> {
  assertAuthSecretsConfigured();
  const db = getPrismaClient();

  const user = await db.user.findUnique({
    where: { email: input.email },
    select: {
      ...USER_SELF_SELECT,
      passwordHash: true,
    },
  });

  const valid = await verifyPasswordConstantTime(input.password, user?.passwordHash);
  if (!user || !valid) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
  }

  const refreshToken = generateRefreshToken();
  const refreshTokenHash = hashRefreshToken(refreshToken);
  const refreshExpiresAt = computeRefreshExpiry();
  const familyId = crypto.randomUUID();
  const now = new Date();

  const session = await db.session.create({
    data: {
      userId: user.id,
      familyId,
      tokenHash: refreshTokenHash,
      userAgent: sanitizeMetaString(meta.userAgent, 512),
      ipAddress: sanitizeMetaString(meta.ipAddress, 64),
      lastUsedAt: now,
      expiresAt: refreshExpiresAt,
    },
    select: { id: true },
  });

  const accessToken = signAccessToken({ userId: user.id, sessionId: session.id });
  const { passwordHash: _omitted, ...safeUser } = user;

  return {
    user: toUserDTO(safeUser),
    accessToken,
    refreshToken,
    refreshExpiresAt,
  };
}

type RotateOutcome =
  | { status: 'ok'; tokens: IssuedAuthTokens }
  | { status: 'reused'; userId: string }
  | { status: 'expired' }
  | { status: 'invalid' };

/**
 * Atomic refresh-token rotation with reuse detection.
 * Uses conditional updateMany inside a transaction and commits family revocation
 * BEFORE throwing so concurrent/replayed token use cannot roll back the revocation.
 */
export async function rotateRefreshToken(
  rawRefreshToken: string,
  meta: SessionClientMeta,
): Promise<IssuedAuthTokens> {
  assertAuthSecretsConfigured();
  const db = getPrismaClient();
  const presentedHash = hashRefreshToken(rawRefreshToken);
  const now = new Date();

  const outcome: RotateOutcome = await db.$transaction(async (tx) => {
    const existing = await tx.session.findUnique({
      where: { tokenHash: presentedHash },
      select: {
        id: true,
        userId: true,
        familyId: true,
        revokedAt: true,
        expiresAt: true,
        user: { select: USER_SELF_SELECT },
      },
    });

    if (!existing) {
      return { status: 'invalid' };
    }

    // Atomic claim: only one concurrent caller can transition revokedAt from null -> now.
    const claimed = await tx.session.updateMany({
      where: {
        id: existing.id,
        tokenHash: presentedHash,
        revokedAt: null,
        expiresAt: { gt: now },
      },
      data: {
        revokedAt: now,
        lastUsedAt: now,
      },
    });

    if (claimed.count !== 1) {
      if (existing.expiresAt <= now && existing.revokedAt === null) {
        return { status: 'expired' };
      }
      // Replay or concurrent double-use detected: revoke EVERY session in this family.
      await tx.session.updateMany({
        where: {
          familyId: existing.familyId,
          revokedAt: null,
        },
        data: { revokedAt: now },
      });
      return { status: 'reused', userId: existing.userId };
    }

    const nextRefreshToken = generateRefreshToken();
    const nextRefreshHash = hashRefreshToken(nextRefreshToken);
    const nextRefreshExpiresAt = computeRefreshExpiry();

    const nextSession = await tx.session.create({
      data: {
        userId: existing.userId,
        familyId: existing.familyId,
        tokenHash: nextRefreshHash,
        userAgent: sanitizeMetaString(meta.userAgent, 512),
        ipAddress: sanitizeMetaString(meta.ipAddress, 64),
        lastUsedAt: now,
        expiresAt: nextRefreshExpiresAt,
      },
      select: { id: true },
    });

    const nextAccessToken = signAccessToken({
      userId: existing.userId,
      sessionId: nextSession.id,
    });

    return {
      status: 'ok',
      tokens: {
        user: toUserDTO(existing.user),
        accessToken: nextAccessToken,
        refreshToken: nextRefreshToken,
        refreshExpiresAt: nextRefreshExpiresAt,
      },
    };
  },
  { maxWait: 10_000, timeout: 15_000 },
  );

  if (outcome.status === 'reused') {
    await disconnectRevokedUser(outcome.userId, 'REFRESH_TOKEN_REUSED');
    throw new AppError(
      401,
      'REFRESH_TOKEN_REUSED',
      'Session invalidated due to refresh token reuse. Please sign in again.',
    );
  }
  if (outcome.status === 'expired') {
    throw new AppError(401, 'REFRESH_TOKEN_EXPIRED', 'Your session has expired. Please sign in again.');
  }
  if (outcome.status === 'invalid') {
    throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Invalid refresh token.');
  }

  return outcome.tokens;
}

export async function revokeCurrentSession(
  rawRefreshToken: string | undefined,
  accessSessionId: string | undefined,
): Promise<string[]> {
  const db = getPrismaClient();
  const now = new Date();
  const revokedSessionIds = new Set<string>();

  if (rawRefreshToken && env.isAuthConfigured) {
    const tokenHash = hashRefreshToken(rawRefreshToken);
    const matching = await db.session.findUnique({
      where: { tokenHash },
      select: { id: true },
    });
    if (matching) {
      await db.session.updateMany({
        where: { id: matching.id, revokedAt: null },
        data: { revokedAt: now },
      });
      revokedSessionIds.add(matching.id);
    }
  }

  if (accessSessionId) {
    await db.session.updateMany({
      where: { id: accessSessionId, revokedAt: null },
      data: { revokedAt: now },
    });
    revokedSessionIds.add(accessSessionId);
  }

  return Array.from(revokedSessionIds);
}

export async function revokeAllUserSessions(userId: string): Promise<number> {
  const db = getPrismaClient();
  const result = await db.session.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return result.count;
}

export async function updateUserProfile(
  userId: string,
  patch: {
    name?: string;
    bio?: string | null;
    jobTitle?: string | null;
    avatarUrl?: string | null;
  },
): Promise<UserDTO> {
  const db = getPrismaClient();
  const updated = await db.user.update({
    where: { id: userId },
    data: {
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.bio !== undefined ? { bio: patch.bio } : {}),
      ...(patch.jobTitle !== undefined ? { jobTitle: patch.jobTitle } : {}),
      ...(patch.avatarUrl !== undefined ? { avatarUrl: patch.avatarUrl } : {}),
    },
    select: USER_SELF_SELECT,
  });
  return toUserDTO(updated);
}

/**
 * Changes the user's password and atomically revokes ALL existing sessions,
 * including the current session, forcing fresh authentication.
 */
export async function changeUserPassword(
  userId: string,
  input: { currentPassword: string; newPassword: string },
): Promise<void> {
  const db = getPrismaClient();
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { id: true, passwordHash: true },
  });

  if (!user) {
    throw new AppError(404, 'USER_NOT_FOUND', 'Account not found.');
  }

  const valid = await verifyPassword(input.currentPassword, user.passwordHash);
  if (!valid) {
    throw new AppError(401, 'INVALID_CURRENT_PASSWORD', 'Current password is incorrect.');
  }

  const nextHash = await hashPassword(input.newPassword);
  const now = new Date();

  await db.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: { passwordHash: nextHash },
    });
    await tx.session.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: now },
    });
  },
  { maxWait: 10_000, timeout: 15_000 },
  );
}

export async function listUserSessions(
  userId: string,
  currentSessionId: string,
): Promise<SessionDTO[]> {
  const db = getPrismaClient();
  const rows = await db.session.findMany({
    where: {
      userId,
      revokedAt: null,
      expiresAt: { gt: new Date() },
    },
    orderBy: [{ lastUsedAt: 'desc' }, { createdAt: 'desc' }],
    select: {
      id: true,
      userAgent: true,
      ipAddress: true,
      createdAt: true,
      lastUsedAt: true,
      expiresAt: true,
    },
  });

  return rows.map((row) => ({
    id: row.id,
    userAgent: row.userAgent,
    ipAddress: row.ipAddress,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
    expiresAt: row.expiresAt.toISOString(),
    isCurrent: row.id === currentSessionId,
  }));
}
