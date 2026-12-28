import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { AppError } from './AppError.js';

// Precomputed valid bcrypt hash (cost 12) for timing-safe dummy compares when an account does not exist.
// Generated once lazily on first miss so module startup stays instantaneous.
let cachedDummyHash: string | null = null;

async function getDummyHash(): Promise<string> {
  if (!cachedDummyHash) {
    cachedDummyHash = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), env.BCRYPT_ROUNDS);
  }
  return cachedDummyHash;
}

export function hashPassword(plainPassword: string): Promise<string> {
  return bcrypt.hash(plainPassword, env.BCRYPT_ROUNDS);
}

export function verifyPassword(plainPassword: string, passwordHash: string): Promise<boolean> {
  return bcrypt.compare(plainPassword, passwordHash);
}

/**
 * Always runs a bcrypt comparison even when no user row exists to reduce email-enumeration timing leaks.
 */
export async function verifyPasswordConstantTime(
  plainPassword: string,
  passwordHash: string | null | undefined,
): Promise<boolean> {
  const hashToCheck = passwordHash ?? (await getDummyHash());
  const matched = await bcrypt.compare(plainPassword, hashToCheck);
  return Boolean(passwordHash && matched);
}

export function generateRefreshToken(): string {
  return crypto.randomBytes(48).toString('base64url');
}

export function assertAuthSecretsConfigured(): void {
  if (!env.isAuthConfigured) {
    throw new AppError(
      500,
      'AUTH_NOT_CONFIGURED',
      'JWT secrets are not configured (minimum 32 characters each).',
    );
  }
}

/**
 * Keyed HMAC-SHA256 digest for storing opaque refresh tokens at rest.
 * Protects against offline lookup even if database rows are ever exposed.
 */
export function hashRefreshToken(rawToken: string): string {
  assertAuthSecretsConfigured();
  return crypto.createHmac('sha256', env.JWT_REFRESH_SECRET).update(rawToken).digest('hex');
}

export function generateInvitationToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

/**
 * Domain-separated HMAC-SHA256 digest for workspace invitation tokens.
 * Cryptographically isolated from refresh-token hashes without requiring extra secrets.
 */
export function hashInvitationToken(rawToken: string): string {
  assertAuthSecretsConfigured();
  return crypto
    .createHmac('sha256', env.JWT_REFRESH_SECRET)
    .update(`invite:${rawToken}`)
    .digest('hex');
}

export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '***';
  const dotIdx = domain.lastIndexOf('.');
  const domainHead = dotIdx > 0 ? domain.slice(0, dotIdx) : domain;
  const domainTld = dotIdx > 0 ? domain.slice(dotIdx) : '';
  return `${local[0] ?? '*'}***@${domainHead[0] ?? '*'}***${domainTld}`;
}

export function parseDurationToMs(duration: string, fallbackMs: number): number {
  const match = /^(\d+)\s*([smhd])$/i.exec(duration.trim());
  if (!match) return fallbackMs;
  const amount = Number(match[1]);
  const unit = match[2]!.toLowerCase();
  const multipliers: Record<string, number> = {
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
  };
  return amount * (multipliers[unit] ?? 1000);
}
