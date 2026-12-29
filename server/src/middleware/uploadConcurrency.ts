import type { RequestHandler } from 'express';
import { AppError } from '../utils/AppError.js';

export interface UploadConcurrencyLimiter {
  middleware: RequestHandler;
  getActiveCount: () => number;
  maxConcurrent: number;
}

/**
 * Immediate-reject per-process concurrency semaphore placed BEFORE multer.memoryStorage()
 * so excess concurrent uploads return 429 before allocating any 5 MB request buffers.
 */
export function createUploadConcurrencyLimiter(maxConcurrent = 4): UploadConcurrencyLimiter {
  const safeMax = Math.max(1, Math.min(16, Math.floor(maxConcurrent)));
  let active = 0;

  const middleware: RequestHandler = (_req, res, next) => {
    if (active >= safeMax) {
      res.setHeader('Retry-After', '2');
      next(
        new AppError(
          429,
          'UPLOAD_CAPACITY_EXCEEDED',
          'Server upload capacity is temporarily full. Please retry shortly.',
        ),
      );
      return;
    }

    active += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      active = Math.max(0, active - 1);
    };

    res.once('finish', release);
    res.once('close', release);
    next();
  };

  return {
    middleware,
    getActiveCount: () => active,
    maxConcurrent: safeMax,
  };
}
