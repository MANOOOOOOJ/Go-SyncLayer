import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { JWT_AUDIENCE, JWT_ISSUER, env } from '../config/env.js';
import {
  generateRefreshToken,
  hashPassword,
  hashRefreshToken,
  verifyPassword,
  verifyPasswordConstantTime,
} from '../utils/crypto.js';
import { signAccessToken, verifyAccessToken } from '../utils/tokens.js';

describe('Auth crypto & JWT unit tests', () => {
  it('hashes and verifies passwords with bcrypt without storing plaintext', async () => {
    const hash = await hashPassword('StrongPass123');
    expect(hash).not.toContain('StrongPass123');
    expect(hash.startsWith('$2')).toBe(true);
    expect(await verifyPassword('StrongPass123', hash)).toBe(true);
    expect(await verifyPassword('WrongPass123', hash)).toBe(false);
    expect(await verifyPasswordConstantTime('AnyPass123', null)).toBe(false);
  });

  it('produces deterministic keyed HMAC-SHA256 digests for refresh tokens', () => {
    const raw = generateRefreshToken();
    expect(raw.length).toBeGreaterThanOrEqual(60);
    if (!env.isAuthConfigured) return;

    const digestA = hashRefreshToken(raw);
    const digestB = hashRefreshToken(raw);
    expect(digestA).toBe(digestB);
    expect(digestA).toMatch(/^[0-9a-f]{64}$/);
  });

  it('signs and strictly verifies JWT issuer, audience, expiry, signature, and HS256 algorithm', () => {
    if (!env.isAuthConfigured) return;

    const userId = crypto.randomUUID();
    const sessionId = crypto.randomUUID();
    const validToken = signAccessToken({ userId, sessionId });
    expect(verifyAccessToken(validToken)).toEqual({ userId, sessionId });

    const wrongAlgo = jwt.sign(
      { sid: sessionId, type: 'access' },
      env.JWT_ACCESS_SECRET,
      { algorithm: 'HS384', issuer: JWT_ISSUER, audience: JWT_AUDIENCE, subject: userId },
    );
    expect(() => verifyAccessToken(wrongAlgo)).toThrowError(/Invalid authentication token/i);

    const wrongIssuer = jwt.sign(
      { sid: sessionId, type: 'access' },
      env.JWT_ACCESS_SECRET,
      { algorithm: 'HS256', issuer: 'other-issuer', audience: JWT_AUDIENCE, subject: userId },
    );
    expect(() => verifyAccessToken(wrongIssuer)).toThrowError(/Invalid authentication token/i);

    const wrongAudience = jwt.sign(
      { sid: sessionId, type: 'access' },
      env.JWT_ACCESS_SECRET,
      { algorithm: 'HS256', issuer: JWT_ISSUER, audience: 'other-audience', subject: userId },
    );
    expect(() => verifyAccessToken(wrongAudience)).toThrowError(/Invalid authentication token/i);

    const wrongSignature = jwt.sign(
      { sid: sessionId, type: 'access' },
      'different-secret-key-at-least-32-chars-long',
      { algorithm: 'HS256', issuer: JWT_ISSUER, audience: JWT_AUDIENCE, subject: userId },
    );
    expect(() => verifyAccessToken(wrongSignature)).toThrowError(/Invalid authentication token/i);

    const expired = jwt.sign(
      { sid: sessionId, type: 'access' },
      env.JWT_ACCESS_SECRET,
      {
        algorithm: 'HS256',
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
        subject: userId,
        expiresIn: '-10s',
      },
    );
    expect(() => verifyAccessToken(expired)).toThrowError(/expired/i);
  });
});
