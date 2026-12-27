import type { ErrorRequestHandler } from 'express';
import type { ApiErrorBody } from '@synclayer/shared';
import { ZodError } from 'zod';
import { env } from '../config/env.js';
import { AppError } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof ZodError) {
    const body: ApiErrorBody = {
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid request payload.',
        details: err.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      },
    };
    res.status(400).json(body);
    return;
  }

  if (err instanceof AppError) {
    const body: ApiErrorBody = {
      ok: false,
      error: {
        code: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      },
    };
    res.status(err.statusCode).json(body);
    return;
  }

  logger.error('Unhandled server error', {
    message: err instanceof Error ? err.message : String(err),
    ...(env.isProd ? {} : { stack: err instanceof Error ? err.stack : undefined }),
  });

  const body: ApiErrorBody = {
    ok: false,
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: env.isProd ? 'Something went wrong.' : err instanceof Error ? err.message : 'Internal error',
    },
  };
  res.status(500).json(body);
};
