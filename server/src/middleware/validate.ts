import type { RequestHandler } from 'express';
import type { ZodType } from 'zod';

/**
 * Validates and replaces `req.body` with the parsed Zod output.
 * ZodError is forwarded to the centralized error handler for structured 400 responses.
 */
export function validateBody<T>(schema: ZodType<T>): RequestHandler {
  return (req, _res, next) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      next(parsed.error);
      return;
    }
    req.body = parsed.data;
    next();
  };
}
