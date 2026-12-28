import type { RequestHandler } from 'express';
import { getPrismaClient } from '../config/db.js';
import { USER_SELF_SELECT, toUserDTO } from '../services/auth.service.js';
import { AppError } from '../utils/AppError.js';
import { ACCESS_COOKIE_NAME } from '../utils/cookies.js';
import { verifyAccessToken } from '../utils/tokens.js';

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

  const db = getPrismaClient();
  const session = await db.session.findFirst({
    where: {
      id: claims.sessionId,
      userId: claims.userId,
      revokedAt: null,
      expiresAt: { gt: new Date() },
    },
    select: {
      id: true,
      userId: true,
      user: { select: USER_SELF_SELECT },
    },
  });

  if (!session) {
    next(new AppError(401, 'SESSION_REVOKED', 'Session is no longer active. Please sign in again.'));
    return;
  }

  req.auth = {
    userId: session.userId,
    sessionId: session.id,
    user: toUserDTO(session.user),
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
    const db = getPrismaClient();
    const session = await db.session.findFirst({
      where: {
        id: claims.sessionId,
        userId: claims.userId,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      select: {
        id: true,
        userId: true,
        user: { select: USER_SELF_SELECT },
      },
    });
    if (session) {
      req.auth = {
        userId: session.userId,
        sessionId: session.id,
        user: toUserDTO(session.user),
      };
    }
  } catch {
    // Ignore invalid/expired cookies for optional auth routes.
  }

  next();
};
