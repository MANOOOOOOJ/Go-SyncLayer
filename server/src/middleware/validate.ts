import type { RequestHandler } from 'express';
import type { ZodType } from 'zod';

/**
 * Validates and replaces `req.body` with the parsed Zod output.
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

/**
 * Validates `req.params` without reassigning Express 5 internals unnecessarily.
 */
export function validateParams<T extends Record<string, string>>(schema: ZodType<T>): RequestHandler {
  return (req, _res, next) => {
    const parsed = schema.safeParse(req.params);
    if (!parsed.success) {
      next(parsed.error);
      return;
    }
    req.params = parsed.data;
    next();
  };
}

/**
 * Express 5-safe query validation: stores parsed output on `res.locals.validatedQuery`
 * because `req.query` is a getter-only property in Express 5.
 */
export function validateQuery<T>(schema: ZodType<T>): RequestHandler {
  return (req, res, next) => {
    const parsed = schema.safeParse(req.query);
    if (!parsed.success) {
      next(parsed.error);
      return;
    }
    res.locals.validatedQuery = parsed.data;
    next();
  };
}
