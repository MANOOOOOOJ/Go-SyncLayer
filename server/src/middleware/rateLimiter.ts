import { ipKeyGenerator, rateLimit, type RateLimitRequestHandler } from 'express-rate-limit';
import { env } from '../config/env.js';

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

export function createCanvasOpsRateLimiter(options?: {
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
        code: 'CANVAS_OPS_RATE_LIMIT_EXCEEDED',
        message: 'Too many canvas updates. Please pause briefly and try again.',
      },
    },
  });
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
