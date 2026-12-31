import { describe, expect, it, vi } from 'vitest';
import { parseServerEnv } from '../config/env.js';

const ACCESS_SECRET = 'a'.repeat(40);
const REFRESH_SECRET = 'b'.repeat(40);
const FAKE_DB_URL = 'postgresql://placeholder:placeholder@db.example.invalid/synclayer?sslmode=require';

function validProdEnv(overrides: Record<string, string | undefined> = {}) {
  return {
    NODE_ENV: 'production',
    PORT: '10000',
    CLIENT_ORIGIN: 'https://synclayer.example.com',
    TRUST_PROXY: '1',
    SERVE_STATIC_SPA: 'true',
    DATABASE_URL: FAKE_DB_URL,
    JWT_ACCESS_SECRET: ACCESS_SECRET,
    JWT_REFRESH_SECRET: REFRESH_SECRET,
    COOKIE_SECURE: 'true',
    COOKIE_SAME_SITE: 'lax',
    BCRYPT_ROUNDS: '12',
    ...overrides,
  };
}

describe('Phase 8A parseServerEnv production & local guardrails', () => {
  it('applies safe development defaults (TRUST_PROXY=false, SERVE_STATIC_SPA=false)', () => {
    const res = parseServerEnv({});
    expect(res.success).toBe(true);
    if (!res.success) return;
    expect(res.data.NODE_ENV).toBe('development');
    expect(res.data.trustProxy).toBe(false);
    expect(res.data.serveStaticSpa).toBe(false);
    expect(res.data.COOKIE_SECURE).toBe(false);
    expect(res.data.COOKIE_SAME_SITE).toBe('lax');
    expect(res.data.isProd).toBe(false);
    expect(res.data.isR2Configured).toBe(false);
  });

  it('accepts a valid Option A single-origin production config with R2 disabled', () => {
    const res = parseServerEnv(validProdEnv());
    expect(res.success).toBe(true);
    if (!res.success) return;
    expect(res.data.isProd).toBe(true);
    expect(res.data.trustProxy).toBe(1);
    expect(res.data.serveStaticSpa).toBe(true);
    expect(res.data.allowedOrigins).toEqual(['https://synclayer.example.com']);
    expect(res.data.isR2Configured).toBe(false);
  });

  it('accepts valid TRUST_PROXY values locally and rejects invalid values', () => {
    for (const [raw, expected] of [
      ['false', false],
      ['0', 0],
      ['1', 1],
      ['2', 2],
      ['true', true],
    ] as const) {
      const ok = parseServerEnv({ NODE_ENV: 'development', TRUST_PROXY: raw });
      expect(ok.success).toBe(true);
      if (ok.success) expect(ok.data.trustProxy).toBe(expected);
    }

    for (const bad of ['', '-1', '1.5', '01', 'abc', 'loopback']) {
      const fail = parseServerEnv({ NODE_ENV: 'development', TRUST_PROXY: bad });
      expect(fail.success).toBe(false);
      if (!fail.success) {
        expect(fail.issues.some((i) => i.path === 'TRUST_PROXY')).toBe(true);
      }
    }
  });

  it('rejects unbounded TRUST_PROXY=true in production', () => {
    const fail = parseServerEnv(validProdEnv({ TRUST_PROXY: 'true' }));
    expect(fail.success).toBe(false);
    if (!fail.success) {
      expect(fail.issues.some((i) => i.path === 'TRUST_PROXY')).toBe(true);
    }
  });

  it('rejects insecure cookies and COOKIE_SAME_SITE=none with SERVE_STATIC_SPA=true in production', () => {
    const insecure = parseServerEnv(validProdEnv({ COOKIE_SECURE: 'false' }));
    expect(insecure.success).toBe(false);
    if (!insecure.success) {
      expect(insecure.issues.some((i) => i.path === 'COOKIE_SECURE')).toBe(true);
    }

    const crossSiteSameOrigin = parseServerEnv(validProdEnv({ COOKIE_SAME_SITE: 'none' }));
    expect(crossSiteSameOrigin.success).toBe(false);
    if (!crossSiteSameOrigin.success) {
      expect(crossSiteSameOrigin.issues.some((i) => i.path === 'COOKIE_SAME_SITE')).toBe(true);
    }
  });

  it('rejects non-HTTPS, localhost, wildcard, trailing-slash, empty, and malformed CLIENT_ORIGIN in production', () => {
    for (const badOrigin of [
      '',
      'http://synclayer.example.com',
      'https://localhost:5173',
      'https://127.0.0.1:4000',
      'https://*.example.com',
      '*',
      'https://synclayer.example.com/',
      'https://synclayer.example.com/app',
      'not-a-url',
      'https://synclayer.example.com,',
    ]) {
      const fail = parseServerEnv(validProdEnv({ CLIENT_ORIGIN: badOrigin }));
      expect(fail.success, `expected CLIENT_ORIGIN=${JSON.stringify(badOrigin)} to fail`).toBe(
        false,
      );
      if (!fail.success) {
        expect(fail.issues.some((i) => i.path === 'CLIENT_ORIGIN')).toBe(true);
      }
    }
  });

  it('rejects missing, weak, and identical JWT secrets without echoing secret values', () => {
    const weak = 'short-secret-value-never-print';
    const weakRes = parseServerEnv(
      validProdEnv({ JWT_ACCESS_SECRET: weak, JWT_REFRESH_SECRET: '' }),
    );
    expect(weakRes.success).toBe(false);
    if (!weakRes.success) {
      const joined = JSON.stringify(weakRes.issues);
      expect(weakRes.issues.some((i) => i.path === 'JWT_ACCESS_SECRET')).toBe(true);
      expect(weakRes.issues.some((i) => i.path === 'JWT_REFRESH_SECRET')).toBe(true);
      expect(joined).not.toContain(weak);
    }

    const dup = 'z'.repeat(48);
    const sameRes = parseServerEnv(
      validProdEnv({ JWT_ACCESS_SECRET: dup, JWT_REFRESH_SECRET: dup }),
    );
    expect(sameRes.success).toBe(false);
    if (!sameRes.success) {
      expect(sameRes.issues.some((i) => i.path === 'JWT_REFRESH_SECRET')).toBe(true);
      expect(JSON.stringify(sameRes.issues)).not.toContain(dup);
    }
  });

  it('preserves R2 all-or-nothing validation and rejects invalid SERVE_STATIC_SPA', () => {
    const partialR2 = parseServerEnv(validProdEnv({ R2_BUCKET_NAME: 'my-bucket' }));
    expect(partialR2.success).toBe(false);
    if (!partialR2.success) {
      expect(partialR2.issues.some((i) => i.path === 'R2_ACCOUNT_ID')).toBe(true);
    }

    const badSpa = parseServerEnv({ SERVE_STATIC_SPA: 'yes' });
    expect(badSpa.success).toBe(false);
    if (!badSpa.success) {
      expect(badSpa.issues.some((i) => i.path === 'SERVE_STATIC_SPA')).toBe(true);
    }
  });

  it('skips automatic dotenv loading when NODE_ENV=production and keeps it enabled in development', async () => {
    const savedEnv = { ...process.env };
    const dotenvConfigSpy = vi.fn();
    try {
      // Case 1: NODE_ENV=production -> dotenv.config MUST NOT be invoked.
      vi.resetModules();
      vi.doMock('dotenv', () => ({ default: { config: dotenvConfigSpy } }));
      for (const k of Object.keys(process.env)) {
        if (k.startsWith('R2_') || k === 'DIRECT_URL') delete process.env[k];
      }
      Object.assign(process.env, validProdEnv());
      await import('../config/env.js');
      expect(dotenvConfigSpy).not.toHaveBeenCalled();

      // Case 2: NODE_ENV=development -> dotenv.config IS invoked against repo-root .env.
      vi.resetModules();
      dotenvConfigSpy.mockClear();
      vi.doMock('dotenv', () => ({ default: { config: dotenvConfigSpy } }));
      process.env.NODE_ENV = 'development';
      await import('../config/env.js');
      expect(dotenvConfigSpy).toHaveBeenCalledTimes(1);
      expect(String(dotenvConfigSpy.mock.calls[0]?.[0]?.path ?? '')).toMatch(/\.env$/);
    } finally {
      vi.doUnmock('dotenv');
      vi.resetModules();
      for (const k of Object.keys(process.env)) {
        if (!(k in savedEnv)) delete process.env[k];
      }
      Object.assign(process.env, savedEnv);
    }
  });
});
