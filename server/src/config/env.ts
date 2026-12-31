import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

// Load repo-root `.env` only outside production so production process env stays strictly authoritative.
const currentDir = path.dirname(fileURLToPath(import.meta.url));
if (process.env.NODE_ENV !== 'production') {
  dotenv.config({ path: path.resolve(currentDir, '../../../.env') });
}

const TRUST_PROXY_INT_RE = /^(0|[1-9][0-9]*)$/;
const LOCAL_PROD_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);

export type TrustProxySetting = boolean | number;

function parseTrustProxyValue(value: string): TrustProxySetting | null {
  const normalized = value.trim().toLowerCase();
  if (normalized === 'false') return false;
  if (normalized === 'true') return true;
  if (TRUST_PROXY_INT_RE.test(normalized)) {
    const hops = Number(normalized);
    if (Number.isSafeInteger(hops) && hops >= 0) return hops;
  }
  return null;
}

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    CLIENT_ORIGIN: z.string().default('http://localhost:5173'),
    TRUST_PROXY: z
      .string()
      .default('false')
      .refine((v) => parseTrustProxyValue(v) !== null, {
        message: 'TRUST_PROXY must be "false", "true", or a non-negative integer hop count.',
      }),
    SERVE_STATIC_SPA: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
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
    if (data.SERVE_STATIC_SPA && data.COOKIE_SAME_SITE === 'none') {
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SAME_SITE'],
        message: 'Same-origin SPA hosting must use COOKIE_SAME_SITE="lax" or "strict".',
      });
    }

    if (data.NODE_ENV === 'production') {
      const trustProxy = parseTrustProxyValue(data.TRUST_PROXY);
      if (trustProxy === true) {
        ctx.addIssue({
          code: 'custom',
          path: ['TRUST_PROXY'],
          message:
            'Unbounded TRUST_PROXY=true is disallowed in production; use "false" or an explicit hop count (e.g. "1").',
        });
      }
      if (!data.COOKIE_SECURE) {
        ctx.addIssue({
          code: 'custom',
          path: ['COOKIE_SECURE'],
          message: 'COOKIE_SECURE must be true in production.',
        });
      }

      const rawOrigins = data.CLIENT_ORIGIN.split(',').map((origin) => origin.trim());
      if (rawOrigins.length === 0 || rawOrigins.some((origin) => origin.length === 0)) {
        ctx.addIssue({
          code: 'custom',
          path: ['CLIENT_ORIGIN'],
          message: 'CLIENT_ORIGIN must contain one or more non-empty HTTPS origins in production.',
        });
      } else {
        for (const origin of rawOrigins) {
          if (origin.includes('*')) {
            ctx.addIssue({
              code: 'custom',
              path: ['CLIENT_ORIGIN'],
              message: 'Wildcard origins are disallowed in CLIENT_ORIGIN in production.',
            });
            continue;
          }
          let parsedOrigin: URL;
          try {
            parsedOrigin = new URL(origin);
          } catch {
            ctx.addIssue({
              code: 'custom',
              path: ['CLIENT_ORIGIN'],
              message: 'CLIENT_ORIGIN contains a malformed origin URL.',
            });
            continue;
          }
          if (parsedOrigin.protocol !== 'https:') {
            ctx.addIssue({
              code: 'custom',
              path: ['CLIENT_ORIGIN'],
              message: 'CLIENT_ORIGIN must use https:// in production.',
            });
          }
          if (origin !== parsedOrigin.origin) {
            ctx.addIssue({
              code: 'custom',
              path: ['CLIENT_ORIGIN'],
              message:
                'CLIENT_ORIGIN entries must be exact origins with no trailing slash, path, query, or credentials.',
            });
          }
          if (LOCAL_PROD_HOSTNAMES.has(parsedOrigin.hostname.toLowerCase())) {
            ctx.addIssue({
              code: 'custom',
              path: ['CLIENT_ORIGIN'],
              message: 'CLIENT_ORIGIN must not use localhost or loopback addresses in production.',
            });
          }
        }
      }

      if (!data.DATABASE_URL.trim()) {
        ctx.addIssue({
          code: 'custom',
          path: ['DATABASE_URL'],
          message: 'DATABASE_URL is required in production.',
        });
      }

      const accessSecret = data.JWT_ACCESS_SECRET.trim();
      const refreshSecret = data.JWT_REFRESH_SECRET.trim();
      if (accessSecret.length < 32) {
        ctx.addIssue({
          code: 'custom',
          path: ['JWT_ACCESS_SECRET'],
          message: 'JWT_ACCESS_SECRET must be at least 32 characters in production.',
        });
      }
      if (refreshSecret.length < 32) {
        ctx.addIssue({
          code: 'custom',
          path: ['JWT_REFRESH_SECRET'],
          message: 'JWT_REFRESH_SECRET must be at least 32 characters in production.',
        });
      }
      if (accessSecret.length >= 32 && refreshSecret.length >= 32 && accessSecret === refreshSecret) {
        ctx.addIssue({
          code: 'custom',
          path: ['JWT_REFRESH_SECRET'],
          message: 'JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be different in production.',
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

export type ParsedEnvData = z.infer<typeof envSchema>;

export interface ServerEnv extends ParsedEnvData {
  allowedOrigins: string[];
  trustProxy: TrustProxySetting;
  serveStaticSpa: boolean;
  isProd: boolean;
  isDatabaseConfigured: boolean;
  isAuthConfigured: boolean;
  isR2Configured: boolean;
}

export interface ParseServerEnvResult {
  success: true;
  data: ServerEnv;
}

export interface ParseServerEnvFailure {
  success: false;
  issues: Array<{ path: string; message: string }>;
}

/**
 * Pure environment parser so production validation rules can be unit tested
 * safely without mutating process state or leaking secret values.
 */
export function parseServerEnv(
  rawInput: Record<string, string | undefined>,
): ParseServerEnvResult | ParseServerEnvFailure {
  const parsed = envSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      success: false,
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    };
  }

  const raw = parsed.data;
  const trustProxy = parseTrustProxyValue(raw.TRUST_PROXY) ?? false;

  return {
    success: true,
    data: {
      ...raw,
      allowedOrigins: raw.CLIENT_ORIGIN.split(',')
        .map((origin) => origin.trim())
        .filter(Boolean),
      trustProxy,
      serveStaticSpa: raw.SERVE_STATIC_SPA,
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
    },
  };
}

const parsed = parseServerEnv(process.env);
if (!parsed.success) {
  console.error('[env] Invalid environment configuration:', parsed.issues);
  process.exit(1);
}

export const JWT_ISSUER = 'go-synclayer-api';
export const JWT_AUDIENCE = 'synclayer-web';

export const env: ServerEnv = parsed.data;
