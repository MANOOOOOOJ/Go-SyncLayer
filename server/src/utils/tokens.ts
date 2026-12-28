import jwt, { type JwtPayload, type SignOptions } from 'jsonwebtoken';
import { JWT_AUDIENCE, JWT_ISSUER, env } from '../config/env.js';
import { AppError } from './AppError.js';
import { assertAuthSecretsConfigured } from './crypto.js';

export interface AccessTokenClaims {
  userId: string;
  sessionId: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function signAccessToken(claims: AccessTokenClaims): string {
  assertAuthSecretsConfigured();
  const options: SignOptions = {
    algorithm: 'HS256',
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
    subject: claims.userId,
    expiresIn: env.ACCESS_TOKEN_TTL as SignOptions['expiresIn'],
  };
  return jwt.sign({ sid: claims.sessionId, type: 'access' }, env.JWT_ACCESS_SECRET, options);
}

/**
 * Strictly validates signature, expiry, issuer, audience, and HS256 algorithm.
 */
export function verifyAccessToken(token: string): AccessTokenClaims {
  assertAuthSecretsConfigured();
  let decoded: string | JwtPayload;
  try {
    decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      algorithms: ['HS256'],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      throw new AppError(401, 'ACCESS_TOKEN_EXPIRED', 'Access token has expired.');
    }
    throw new AppError(401, 'INVALID_ACCESS_TOKEN', 'Invalid authentication token.');
  }

  if (typeof decoded !== 'object' || decoded === null) {
    throw new AppError(401, 'INVALID_ACCESS_TOKEN', 'Invalid authentication token payload.');
  }

  const sub = decoded.sub;
  const sid = decoded.sid;
  const type = decoded.type;

  if (
    type !== 'access' ||
    typeof sub !== 'string' ||
    typeof sid !== 'string' ||
    !UUID_PATTERN.test(sub) ||
    !UUID_PATTERN.test(sid)
  ) {
    throw new AppError(401, 'INVALID_ACCESS_TOKEN', 'Invalid authentication token claims.');
  }

  return { userId: sub, sessionId: sid };
}
