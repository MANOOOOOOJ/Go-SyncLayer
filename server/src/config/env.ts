import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

// Load repo-root `.env` regardless of whether process starts from root or `/server` workspace.
const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(currentDir, '../../../.env') });

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    CLIENT_ORIGIN: z.string().default('http://localhost:5173'),
    DATABASE_URL: z.string().optional().default(''),
    DIRECT_URL: z.string().optional().default(''),
    TEST_DATABASE_URL: z.string().optional().default(''),
    JWT_ACCESS_SECRET: z.string().optional().default(''),
    JWT_REFRESH_SECRET: z.string().optional().default(''),
    ACCESS_TOKEN_TTL: z.string().default('15m'),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
    BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(14).default(12),
    COOKIE_DOMAIN: z.string().optional().default(''),
    COOKIE_SECURE: z
      .string()
      .optional()
      .transform((v) => v === 'true'),
    COOKIE_SAME_SITE: z.enum(['lax', 'strict', 'none']).default('lax'),
    RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(15 * 60 * 1000),
    RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(100),
    R2_ACCOUNT_ID: z.string().optional().default(''),
    R2_ACCESS_KEY_ID: z.string().optional().default(''),
    R2_SECRET_ACCESS_KEY: z.string().optional().default(''),
    R2_BUCKET_NAME: z.string().optional().default(''),
    R2_ENDPOINT: z.string().optional().default(''),
    ASSET_MAX_CONCURRENT_UPLOADS: z.coerce.number().int().min(1).max(16).default(4),
  })
  .superRefine((data, ctx) => {
    const r2Fields = [
      ['R2_ACCOUNT_ID', data.R2_ACCOUNT_ID],
      ['R2_ACCESS_KEY_ID', data.R2_ACCESS_KEY_ID],
      ['R2_SECRET_ACCESS_KEY', data.R2_SECRET_ACCESS_KEY],
      ['R2_BUCKET_NAME', data.R2_BUCKET_NAME],
      ['R2_ENDPOINT', data.R2_ENDPOINT],
    ] as const;
    const populatedCount = r2Fields.filter(([, value]) => value.trim().length > 0).length;
    if (populatedCount > 0 && populatedCount < r2Fields.length) {
      for (const [key, value] of r2Fields) {
        if (value.trim().length === 0) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: `${key} is required when Cloudflare R2 storage is partially configured.`,
          });
        }
      }
    }
    if (data.R2_ENDPOINT.trim().length > 0) {
      try {
        const parsedEndpoint = new URL(data.R2_ENDPOINT.trim());
        if (parsedEndpoint.protocol !== 'https:') {
          ctx.addIssue({
            code: 'custom',
            path: ['R2_ENDPOINT'],
            message: 'R2_ENDPOINT must use https://.',
          });
        }
      } catch {
        ctx.addIssue({
          code: 'custom',
          path: ['R2_ENDPOINT'],
          message: 'R2_ENDPOINT must be a valid https:// URL.',
        });
      }
    }
    if (data.COOKIE_SAME_SITE === 'none' && !data.COOKIE_SECURE) {
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SECURE'],
        message: 'COOKIE_SECURE must be true when COOKIE_SAME_SITE is "none".',
      });
    }
    if (data.NODE_ENV === 'production') {
      if (!data.DATABASE_URL) {
        ctx.addIssue({
          code: 'custom',
          path: ['DATABASE_URL'],
          message: 'DATABASE_URL is required in production.',
        });
      }
      if (data.JWT_ACCESS_SECRET.length < 32) {
        ctx.addIssue({
          code: 'custom',
          path: ['JWT_ACCESS_SECRET'],
          message: 'JWT_ACCESS_SECRET must be at least 32 characters in production.',
        });
      }
      if (data.JWT_REFRESH_SECRET.length < 32) {
        ctx.addIssue({
          code: 'custom',
          path: ['JWT_REFRESH_SECRET'],
          message: 'JWT_REFRESH_SECRET must be at least 32 characters in production.',
        });
      }
      if (data.BCRYPT_ROUNDS < 10) {
        ctx.addIssue({
          code: 'custom',
          path: ['BCRYPT_ROUNDS'],
          message: 'BCRYPT_ROUNDS must be at least 10 in production.',
        });
      }
    }
  });

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('[env] Invalid environment configuration:', z.treeifyError(parsed.error));
  process.exit(1);
}

const raw = parsed.data;

export const JWT_ISSUER = 'go-synclayer-api';
export const JWT_AUDIENCE = 'synclayer-web';

export const env = {
  ...raw,
  allowedOrigins: raw.CLIENT_ORIGIN.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
  isProd: raw.NODE_ENV === 'production',
  isDatabaseConfigured: raw.DATABASE_URL.trim().length > 0,
  isAuthConfigured:
    raw.JWT_ACCESS_SECRET.trim().length >= 32 && raw.JWT_REFRESH_SECRET.trim().length >= 32,
  isR2Configured:
    raw.R2_ACCOUNT_ID.trim().length > 0 &&
    raw.R2_ACCESS_KEY_ID.trim().length > 0 &&
    raw.R2_SECRET_ACCESS_KEY.trim().length > 0 &&
    raw.R2_BUCKET_NAME.trim().length > 0 &&
    raw.R2_ENDPOINT.trim().length > 0,
} as const;
