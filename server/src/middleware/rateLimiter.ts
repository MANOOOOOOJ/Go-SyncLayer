import { ipKeyGenerator, rateLimit, type RateLimitRequestHandler } from 'express-rate-limit';
import { SYNC_LIMITS } from '@synclayer/shared';
import type { RequestHandler } from 'express';
import { env } from '../config/env.js';
import { emitRateLimitRejected } from '../utils/syncTelemetry.js';

const CANVAS_OPS_PATH_RE = /^\/workspaces\/[^/]+\/documents\/[^/]+\/ops\/?$/;
const COMMENT_PATH_RE = /^\/workspaces\/[^/]+\/documents\/[^/]+\/comments(?:\/.*)?$/;
const ASSET_PATH_RE = /^\/workspaces\/[^/]+\/assets(?:\/.*)?$/;
const VERSION_PATH_RE = /^\/workspaces\/[^/]+\/documents\/[^/]+\/versions(?:\/.*)?$/;

/**
 * Exempts high-frequency canvas `/ops` batches from the stricter global API limiter
 * so active drawing is governed solely by `canvasOpsRateLimiter` (120 req/min).
 */
export function isCanvasOpsPath(path: string): boolean {
  return CANVAS_OPS_PATH_RE.test(path);
}

/**
 * Exempts board comment/reaction endpoints from the stricter global API limiter
 * so discussions are governed by `commentRateLimiter` (60 req/min per user/IP).
 */
export function isCommentPath(path: string): boolean {
  return COMMENT_PATH_RE.test(path);
}

/**
 * Exempts workspace image asset upload/download routes from the global API limiter
 * so board image loads and uploads use their dedicated per-endpoint rate limiters.
 */
export function isAssetPath(path: string): boolean {
  return ASSET_PATH_RE.test(path);
}

/**
 * Exempts board version history endpoints from the global API limiter
 * so snapshot listing/preview/save/restore use `versionRateLimiter` (30 req/min per user/IP).
 */
export function isVersionPath(path: string): boolean {
  return VERSION_PATH_RE.test(path);
}

export const apiRateLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  limit: env.RATE_LIMIT_MAX_REQUESTS,
  skip: (req) =>
    isCanvasOpsPath(req.path) ||
    isCommentPath(req.path) ||
    isAssetPath(req.path) ||
    isVersionPath(req.path),
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: {
    ok: false,
    error: {
      code: 'RATE_LIMIT_EXCEEDED',
      message: 'Too many requests. Please slow down and try again shortly.',
    },
  },
});

export function createAuthRateLimiter(options?: {
  max?: number;
  windowMs?: number;
  skipSuccessfulRequests?: boolean;
}): RateLimitRequestHandler {
  return rateLimit({
    windowMs: options?.windowMs ?? 15 * 60 * 1000,
    limit: options?.max ?? 10,
    skipSuccessfulRequests: options?.skipSuccessfulRequests ?? false,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
      ok: false,
      error: {
        code: 'AUTH_RATE_LIMIT_EXCEEDED',
        message: 'Too many authentication attempts. Please try again in a few minutes.',
      },
    },
  });
}

export const authRateLimiter = createAuthRateLimiter({ max: 10 });
export const loginRateLimiter = createAuthRateLimiter({ max: 10, skipSuccessfulRequests: true });
export const refreshRateLimiter = createAuthRateLimiter({ max: 30 });
export const inviteRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: {
    ok: false,
    error: {
      code: 'INVITE_RATE_LIMIT_EXCEEDED',
      message: 'Too many invitation requests. Please wait a few minutes and try again.',
    },
  },
});

const CANVAS_OPS_WINDOW_MS = 60 * 1000;
const sharedCanvasOpsBuckets = new Map<string, number[]>();

/**
 * Shared in-process per-user sliding-window limiter used by BOTH REST `/ops` and Socket.IO
 * `canvas:ops` so a single user cannot double-dip 120 REST + 120 Socket = 240 req/min.
 * Scaling limitation: single-instance only (distributed limiter planned for Phase 7E / Redis).
 */
export function consumeSharedCanvasOpsUserLimit(
  userId: string,
  max: number = SYNC_LIMITS.MAX_CANVAS_OPS_USER_RATE_PER_MIN,
  windowMs: number = CANVAS_OPS_WINDOW_MS,
  now = Date.now(),
): { allowed: boolean; retryAfterMs: number } {
  const cutoff = now - windowMs;
  const prev = sharedCanvasOpsBuckets.get(userId);
  const active = prev ? prev.filter((ts) => ts > cutoff) : [];

  if (active.length >= max) {
    sharedCanvasOpsBuckets.set(userId, active);
    const oldest = active[0] ?? now;
    return { allowed: false, retryAfterMs: Math.max(1, windowMs - (now - oldest)) };
  }

  active.push(now);
  sharedCanvasOpsBuckets.set(userId, active);

  // Opportunistic sweep keeps memory bounded without background timers.
  if (sharedCanvasOpsBuckets.size > 1000) {
    for (const [key, timestamps] of sharedCanvasOpsBuckets.entries()) {
      if (timestamps.length === 0 || timestamps[timestamps.length - 1]! <= cutoff) {
        sharedCanvasOpsBuckets.delete(key);
      }
    }
  }

  return { allowed: true, retryAfterMs: 0 };
}

export function resetSharedCanvasOpsUserLimiter(): void {
  sharedCanvasOpsBuckets.clear();
}

export function createCanvasOpsRateLimiter(options?: {
  max?: number;
  windowMs?: number;
}): RateLimitRequestHandler | RequestHandler {
  const max = options?.max ?? SYNC_LIMITS.MAX_CANVAS_OPS_USER_RATE_PER_MIN;
  const windowMs = options?.windowMs ?? CANVAS_OPS_WINDOW_MS;

  // Custom options (e.g. isolated unit tests) use an independent express-rate-limit store.
  if (options) {
    return rateLimit({
      windowMs,
      limit: max,
      keyGenerator: (req) =>
        req.auth ? `user:${req.auth.userId}` : ipKeyGenerator(req.ip ?? 'unknown'),
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      message: {
        ok: false,
        error: {
          code: 'CANVAS_OPS_RATE_LIMIT_EXCEEDED',
          message: 'Too many canvas updates. Please pause briefly and try again.',
        },
      },
    });
  }

  const ipFallbackLimiter = rateLimit({
    windowMs,
    limit: max,
    keyGenerator: (req) => ipKeyGenerator(req.ip ?? 'unknown'),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
      ok: false,
      error: {
        code: 'CANVAS_OPS_RATE_LIMIT_EXCEEDED',
        message: 'Too many canvas updates. Please pause briefly and try again.',
      },
    },
  });

  // Authenticated requests share the exact per-user bucket with Socket.IO `canvas:ops`.
  const handler: RequestHandler = (req, res, next) => {
    if (!req.auth) {
      ipFallbackLimiter(req, res, next);
      return;
    }
    const check = consumeSharedCanvasOpsUserLimit(req.auth.userId, max, windowMs);
    if (!check.allowed) {
      emitRateLimitRejected({ scope: 'user_ops', transport: 'rest' });
      res.setHeader('Retry-After', String(Math.ceil(check.retryAfterMs / 1000)));
      res.status(429).json({
        ok: false,
        error: {
          code: 'CANVAS_OPS_RATE_LIMIT_EXCEEDED',
          message: 'Too many canvas updates. Please pause briefly and try again.',
        },
      });
      return;
    }
    next();
  };

  return handler;
}

export const canvasOpsRateLimiter = createCanvasOpsRateLimiter();

export function createCommentRateLimiter(options?: {
  max?: number;
  windowMs?: number;
}): RateLimitRequestHandler {
  return rateLimit({
    windowMs: options?.windowMs ?? 60 * 1000,
    limit: options?.max ?? 60,
    keyGenerator: (req) =>
      req.auth ? `user:${req.auth.userId}` : ipKeyGenerator(req.ip ?? 'unknown'),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
      ok: false,
      error: {
        code: 'COMMENT_RATE_LIMIT_EXCEEDED',
        message: 'Too many comment requests. Please pause briefly and try again.',
      },
    },
  });
}

export const commentRateLimiter = createCommentRateLimiter();

export function createAssetUploadRateLimiter(options?: {
  max?: number;
  windowMs?: number;
}): RateLimitRequestHandler {
  return rateLimit({
    windowMs: options?.windowMs ?? 60 * 1000,
    limit: options?.max ?? 20,
    keyGenerator: (req) =>
      req.auth ? `user:${req.auth.userId}` : ipKeyGenerator(req.ip ?? 'unknown'),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
      ok: false,
      error: {
        code: 'ASSET_UPLOAD_RATE_LIMIT_EXCEEDED',
        message: 'Too many image uploads. Please wait a moment and try again.',
      },
    },
  });
}

export function createAssetDownloadRateLimiter(options?: {
  max?: number;
  windowMs?: number;
}): RateLimitRequestHandler {
  return rateLimit({
    windowMs: options?.windowMs ?? 60 * 1000,
    limit: options?.max ?? 120,
    keyGenerator: (req) =>
      req.auth ? `user:${req.auth.userId}` : ipKeyGenerator(req.ip ?? 'unknown'),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
      ok: false,
      error: {
        code: 'ASSET_DOWNLOAD_RATE_LIMIT_EXCEEDED',
        message: 'Too many image requests. Please slow down briefly.',
      },
    },
  });
}

export const assetUploadRateLimiter = createAssetUploadRateLimiter();
export const assetDownloadRateLimiter = createAssetDownloadRateLimiter();

export function createVersionRateLimiter(options?: {
  max?: number;
  windowMs?: number;
}): RateLimitRequestHandler {
  return rateLimit({
    windowMs: options?.windowMs ?? 60 * 1000,
    limit: options?.max ?? 30,
    keyGenerator: (req) =>
      req.auth ? `user:${req.auth.userId}` : ipKeyGenerator(req.ip ?? 'unknown'),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
      ok: false,
      error: {
        code: 'VERSION_RATE_LIMIT_EXCEEDED',
        message: 'Too many version history requests. Please pause briefly and try again.',
      },
    },
  });
}

export const versionRateLimiter = createVersionRateLimiter();
