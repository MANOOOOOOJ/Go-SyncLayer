import type { UserDTO } from '@synclayer/shared';
import type { RequestHandler } from 'express';
import { getPrismaClient } from '../config/db.js';
import { USER_SELF_SELECT, toUserDTO } from '../services/auth.service.js';
import { AppError } from '../utils/AppError.js';
import { ACCESS_COOKIE_NAME } from '../utils/cookies.js';
import { verifyAccessToken } from '../utils/tokens.js';

export interface ActiveSessionContext {
  userId: string;
  sessionId: string;
  expiresAt: Date;
  user: UserDTO;
}

/**
 * Shared DB session verifier reused by both HTTP auth middleware and Socket.IO handshake/rechecks.
 * Guarantees revoked or expired sessions are rejected immediately with zero duplicated query logic.
 */
export async function validateActiveSession(
  sessionId: string,
  userId: string,
): Promise<ActiveSessionContext | null> {
  const db = getPrismaClient();
  const session = await db.session.findFirst({
    where: {
      id: sessionId,
      userId,
      revokedAt: null,
      expiresAt: { gt: new Date() },
    },
    select: {
      id: true,
      userId: true,
      expiresAt: true,
      user: { select: USER_SELF_SELECT },
    },
  });

  if (!session) return null;
  return {
    userId: session.userId,
    sessionId: session.id,
    expiresAt: session.expiresAt,
    user: toUserDTO(session.user),
  };
}

/**
 * Verifies the HTTP-only access JWT (signature, expiry, issuer, audience, HS256)
 * AND verifies in PostgreSQL on EVERY authenticated request that the backing session
 * has not been revoked or expired.
 */
export const requireAuth: RequestHandler = async (req, _res, next) => {
  const token = req.cookies?.[ACCESS_COOKIE_NAME];
  if (typeof token !== 'string' || !token) {
    next(new AppError(401, 'UNAUTHORIZED', 'Authentication required.'));
    return;
  }

  let claims: { userId: string; sessionId: string };
  try {
    claims = verifyAccessToken(token);
  } catch (error) {
    next(error);
    return;
  }

  const session = await validateActiveSession(claims.sessionId, claims.userId);
  if (!session) {
    next(new AppError(401, 'SESSION_REVOKED', 'Session is no longer active. Please sign in again.'));
    return;
  }

  req.auth = {
    userId: session.userId,
    sessionId: session.sessionId,
    user: session.user,
  };
  next();
};

export const optionalAuth: RequestHandler = async (req, _res, next) => {
  const token = req.cookies?.[ACCESS_COOKIE_NAME];
  if (typeof token !== 'string' || !token) {
    next();
    return;
  }

  try {
    const claims = verifyAccessToken(token);
    const session = await validateActiveSession(claims.sessionId, claims.userId);
    if (session) {
      req.auth = {
        userId: session.userId,
        sessionId: session.sessionId,
        user: session.user,
      };
    }
  } catch {
    // Ignore invalid/expired cookies for optional auth routes.
  }

  next();
};
