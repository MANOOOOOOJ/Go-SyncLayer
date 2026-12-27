import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  CLIENT_ORIGIN: z.string().default('http://localhost:5173'),
  DATABASE_URL: z.string().optional().default(''),
  JWT_ACCESS_SECRET: z.string().optional().default(''),
  JWT_REFRESH_SECRET: z.string().optional().default(''),
  ACCESS_TOKEN_TTL: z.string().default('15m'),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  COOKIE_DOMAIN: z.string().optional().default(''),
  COOKIE_SECURE: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  COOKIE_SAME_SITE: z.enum(['lax', 'strict', 'none']).default('lax'),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(15 * 60 * 1000),
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(100),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('[env] Invalid environment configuration:', z.treeifyError(parsed.error));
  process.exit(1);
}

const raw = parsed.data;

if (raw.NODE_ENV === 'production') {
  if (!raw.DATABASE_URL) {
    throw new Error('[env] DATABASE_URL is required in production.');
  }
  if (raw.JWT_ACCESS_SECRET.length < 32 || raw.JWT_REFRESH_SECRET.length < 32) {
    throw new Error('[env] JWT secrets must be at least 32 characters in production.');
  }
}

export const env = {
  ...raw,
  allowedOrigins: raw.CLIENT_ORIGIN.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
  isProd: raw.NODE_ENV === 'production',
  isDatabaseConfigured: raw.DATABASE_URL.trim().length > 0,
} as const;
