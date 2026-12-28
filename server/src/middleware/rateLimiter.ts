import { rateLimit, type RateLimitRequestHandler } from 'express-rate-limit';
import { env } from '../config/env.js';

export const apiRateLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  limit: env.RATE_LIMIT_MAX_REQUESTS,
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
