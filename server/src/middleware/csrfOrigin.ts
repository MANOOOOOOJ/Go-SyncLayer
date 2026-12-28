import type { RequestHandler } from 'express';
import { env } from '../config/env.js';
import { AppError } from '../utils/AppError.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Defense-in-depth CSRF check for cookie-authenticated state-changing endpoints.
 * Validates Origin (or Referer origin fallback) against the configured allowlist.
 */
export const csrfOriginProtection: RequestHandler = (req, _res, next) => {
  if (SAFE_METHODS.has(req.method)) {
    next();
    return;
  }

  const originHeader = req.get('origin');
  const refererHeader = req.get('referer');

  let candidateOrigin: string | null = null;
  if (originHeader) {
    candidateOrigin = originHeader;
  } else if (refererHeader) {
    try {
      candidateOrigin = new URL(refererHeader).origin;
    } catch {
      next(new AppError(403, 'CSRF_ORIGIN_DENIED', 'Invalid Referer header.'));
      return;
    }
  }

  // Allow non-browser / server-to-server requests that send neither Origin nor Referer.
  if (!candidateOrigin) {
    next();
    return;
  }

  if (!env.allowedOrigins.includes(candidateOrigin)) {
    next(
      new AppError(403, 'CSRF_ORIGIN_DENIED', 'Cross-origin state-changing request denied.'),
    );
    return;
  }

  next();
};
