import type { IncomingHttpHeaders } from 'node:http';
import type { Socket } from 'socket.io';
import type {
  ClientToServerEvents,
  InterServerEvents,
  ServerToClientEvents,
  SocketData,
} from '@synclayer/shared';
import { env } from '../config/env.js';
import { validateActiveSession } from '../middleware/auth.js';
import { AppError } from '../utils/AppError.js';
import { ACCESS_COOKIE_NAME } from '../utils/cookies.js';
import { logger } from '../utils/logger.js';
import { verifyAccessToken } from '../utils/tokens.js';

type TypedSocket = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData
>;

export class SocketAuthError extends Error {
  readonly code: string;
  readonly data: { code: string; message: string };

  constructor(code: string, message: string) {
    super(code);
    this.name = 'SocketAuthError';
    this.code = code;
    this.data = { code, message };
  }
}

/**
 * Safely parses a raw HTTP Cookie header without logging or throwing on malformed escapes.
 * Preserves the first value seen for each cookie name (RFC 6265 / cookie-parser precedence).
 */
export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;

  const pairs = header.split(';');
  for (const pair of pairs) {
    const eqIdx = pair.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = pair.slice(0, eqIdx).trim();
    if (!key || Object.prototype.hasOwnProperty.call(result, key)) continue;
    const rawValue = pair.slice(eqIdx + 1).trim();
    const unquoted =
      rawValue.length >= 2 && rawValue.startsWith('"') && rawValue.endsWith('"')
        ? rawValue.slice(1, -1)
        : rawValue;
    try {
      result[key] = decodeURIComponent(unquoted);
    } catch {
      // Ignore malformed percent-encoding instead of crashing the handshake.
    }
  }
  return result;
}

/**
 * Validates Socket.IO Origin (or Referer origin fallback) against the configured allowlist.
 * Mirrors `csrfOriginProtection` for both HTTP polling and WebSocket upgrades.
 */
export function checkSocketOrigin(
  headers: IncomingHttpHeaders,
  allowedOrigins: readonly string[] = env.allowedOrigins,
): { allowed: boolean; reason?: string } {
  const originHeader = headers.origin;
  const refererHeader = headers.referer;

  let candidateOrigin: string | null = null;
  if (typeof originHeader === 'string' && originHeader.trim().length > 0) {
    candidateOrigin = originHeader.trim();
  } else if (typeof refererHeader === 'string' && refererHeader.trim().length > 0) {
    try {
      candidateOrigin = new URL(refererHeader).origin;
    } catch {
      return { allowed: false, reason: 'Invalid Referer header.' };
    }
  }

  // Non-browser / server-to-server clients may omit both Origin and Referer.
  if (!candidateOrigin) {
    return { allowed: true };
  }

  if (!allowedOrigins.includes(candidateOrigin)) {
    return { allowed: false, reason: 'Origin is not allowed.' };
  }
  return { allowed: true };
}

/**
 * Process-local sliding-window rate limiter for Socket.IO events.
 * Single-instance only — multi-replica deployments must move this counter to Redis (Phase 7E).
 */
export class SocketRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  constructor(
    private readonly maxEvents: number,
    private readonly windowMs: number,
  ) {}

  consume(key: string, now = Date.now()): boolean {
    const cutoff = now - this.windowMs;
    const prev = this.buckets.get(key);
    const active = prev ? prev.filter((ts) => ts > cutoff) : [];

    if (active.length >= this.maxEvents) {
      this.buckets.set(key, active);
      return false;
    }

    active.push(now);
    this.buckets.set(key, active);

    // Opportunistic sweep keeps map bounded without background timers.
    if (this.buckets.size > 1000) {
      for (const [bucketKey, timestamps] of this.buckets.entries()) {
        if (timestamps.length === 0 || timestamps[timestamps.length - 1]! <= cutoff) {
          this.buckets.delete(bucketKey);
        }
      }
    }

    return true;
  }

  clear(): void {
    this.buckets.clear();
  }
}

/**
 * Socket.IO handshake authentication middleware.
 * Reuses the exact HTTP-only cookie (`sl_access`), HS256 JWT verification,
 * Origin allowlist, and PostgreSQL session revocation check from REST auth.
 * Never logs cookies, raw tokens, or sensitive headers.
 */
export function createSocketAuthMiddleware() {
  return async (socket: TypedSocket, next: (err?: Error) => void): Promise<void> => {
    try {
      const originCheck = checkSocketOrigin(socket.handshake.headers);
      if (!originCheck.allowed) {
        logger.warn('Socket handshake rejected: disallowed origin', { socketId: socket.id });
        next(new SocketAuthError('ORIGIN_DENIED', originCheck.reason ?? 'Origin not allowed.'));
        return;
      }

      const cookies = parseCookieHeader(socket.handshake.headers.cookie);
      const token = cookies[ACCESS_COOKIE_NAME];
      if (!token) {
        next(new SocketAuthError('UNAUTHORIZED', 'Authentication required.'));
        return;
      }

      let claims: { userId: string; sessionId: string };
      try {
        claims = verifyAccessToken(token);
      } catch (error) {
        if (error instanceof AppError) {
          next(new SocketAuthError(error.code, error.message));
          return;
        }
        next(new SocketAuthError('INVALID_ACCESS_TOKEN', 'Invalid authentication token.'));
        return;
      }

      const session = await validateActiveSession(claims.sessionId, claims.userId);
      if (!session) {
        next(
          new SocketAuthError(
            'SESSION_REVOKED',
            'Session is no longer active. Please sign in again.',
          ),
        );
        return;
      }

      // Populate strictly verified server-side identity; never trust client-supplied fields.
      socket.data.userId = session.userId;
      socket.data.sessionId = session.sessionId;
      socket.data.sessionExpiresAt = session.expiresAt.getTime();
      socket.data.userName = session.user.name;
      socket.data.avatarUrl = session.user.avatarUrl;
      socket.data.joinedWorkspaces = new Set();
      socket.data.joinedDocuments = new Map();

      next();
    } catch (error) {
      logger.error('Socket handshake failed unexpectedly', {
        socketId: socket.id,
        message: error instanceof Error ? error.message : 'Unknown error',
      });
      next(new SocketAuthError('AUTH_UNAVAILABLE', 'Authentication verification failed.'));
    }
  };
}
