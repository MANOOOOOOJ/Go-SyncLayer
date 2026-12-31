import { describe, expect, it } from 'vitest';
import {
  SYNTHETIC_EMAIL_DOMAIN,
  TEST_TARGET_ALLOWLIST_ENV,
  assertAllowedTestDatabase,
  assertSyntheticTestEmail,
  createSyntheticTestEmail,
  getSyntheticTestPassword,
  parseAllowedTestDbTargets,
} from './helpers/testTargetGuard.js';

const FAKE_PASS = 'fake-password-never-real';
const DEV_URL = `postgresql://tester:${FAKE_PASS}@ep-dev-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require`;
const DEV_DIRECT_URL = `postgresql://tester:${FAKE_PASS}@ep-dev-direct.ap-southeast-1.aws.neon.tech/neondb?sslmode=require`;
const PROD_URL = `postgresql://tester:${FAKE_PASS}@db.prod.example.internal/synclayer?sslmode=require`;
const UNKNOWN_URL = `postgresql://tester:${FAKE_PASS}@unknown-host.example.internal/otherdb`;

describe('testTargetGuard fail-closed isolation', () => {
  it('fails closed when allowlist is missing, empty, wildcarded, malformed, or production-like', () => {
    for (const bad of [
      undefined,
      '',
      '   ',
      '*',
      '*.neon.tech',
      'ep-dev.neon.tech,',
      'postgresql://ep-dev.neon.tech/neondb',
      'user@ep-dev.neon.tech/neondb',
      'ep-dev.neon.tech/neondb?sslmode=require',
      'ep-dev.neon.tech:99999/neondb',
      'db.prod.internal/synclayer',
      'ep-dev.neon.tech/synclayer_production',
    ]) {
      expect(() => parseAllowedTestDbTargets(bad)).toThrow(TEST_TARGET_ALLOWLIST_ENV);
    }
  });

  it('refuses NODE_ENV=production, missing URLs, unknown hosts, production targets, and unallowlisted DIRECT_URL without leaking secrets', () => {
    const validAllowlist =
      'ep-dev-pooler.ap-southeast-1.aws.neon.tech/neondb,ep-dev-direct.ap-southeast-1.aws.neon.tech/neondb';

    const expectSafeThrow = (fn: () => unknown) => {
      let message = '';
      try {
        fn();
      } catch (err) {
        message = err instanceof Error ? err.message : String(err);
      }
      expect(message.length).toBeGreaterThan(0);
      expect(message).not.toContain(FAKE_PASS);
      expect(message).not.toContain('postgresql://');
      expect(message).not.toContain('tester');
    };

    expectSafeThrow(() =>
      assertAllowedTestDatabase({
        nodeEnv: 'production',
        databaseUrl: DEV_URL,
        allowlist: validAllowlist,
      }),
    );

    expectSafeThrow(() =>
      assertAllowedTestDatabase({
        nodeEnv: 'test',
        databaseUrl: '',
        allowlist: validAllowlist,
      }),
    );

    expectSafeThrow(() =>
      assertAllowedTestDatabase({
        nodeEnv: 'test',
        databaseUrl: DEV_URL,
        allowlist: '',
      }),
    );

    expectSafeThrow(() =>
      assertAllowedTestDatabase({
        nodeEnv: 'test',
        databaseUrl: UNKNOWN_URL,
        allowlist: validAllowlist,
      }),
    );

    expectSafeThrow(() =>
      assertAllowedTestDatabase({
        nodeEnv: 'test',
        databaseUrl: PROD_URL,
        allowlist: validAllowlist,
      }),
    );

    // Safe DATABASE_URL + unallowlisted DIRECT_URL MUST still fail closed!
    expectSafeThrow(() =>
      assertAllowedTestDatabase({
        nodeEnv: 'test',
        databaseUrl: DEV_URL,
        directUrl: PROD_URL,
        allowlist: validAllowlist,
      }),
    );

    // Wrong database name on same host MUST fail closed when /dbname is specified.
    expectSafeThrow(() =>
      assertAllowedTestDatabase({
        nodeEnv: 'test',
        databaseUrl: `postgresql://tester:${FAKE_PASS}@ep-dev-pooler.ap-southeast-1.aws.neon.tech/other_db`,
        allowlist: validAllowlist,
      }),
    );

    // Exact allowlisted host/db passes both pooled and direct URLs.
    expect(
      assertAllowedTestDatabase({
        nodeEnv: 'test',
        databaseUrl: DEV_URL,
        directUrl: DEV_DIRECT_URL,
        allowlist: validAllowlist,
      }),
    ).toEqual({ checkedUrls: 2, allowlistEntries: 2 });

    // Localhost test database with explicit port/dbname passes.
    expect(
      assertAllowedTestDatabase({
        nodeEnv: 'test',
        databaseUrl: `postgresql://postgres:${FAKE_PASS}@localhost:5432/synclayer_test`,
        allowlist: 'localhost:5432/synclayer_test',
      }),
    ).toEqual({ checkedUrls: 1, allowlistEntries: 1 });
  });

  it('enforces @synclayer-test.local synthetic identities and generates distinct ephemeral passwords', () => {
    const email = createSyntheticTestEmail('Chaos Owner');
    expect(email.endsWith(SYNTHETIC_EMAIL_DOMAIN)).toBe(true);
    expect(assertSyntheticTestEmail(email)).toBe(email);

    expect(() => assertSyntheticTestEmail('real.person@gmail.com')).toThrow(
      SYNTHETIC_EMAIL_DOMAIN,
    );
    expect(() => assertSyntheticTestEmail(SYNTHETIC_EMAIL_DOMAIN)).toThrow(
      SYNTHETIC_EMAIL_DOMAIN,
    );

    const primary = getSyntheticTestPassword('primary');
    const rotated = getSyntheticTestPassword('rotated');
    const wrong = getSyntheticTestPassword('wrong');
    expect(primary).toBe(getSyntheticTestPassword('primary'));
    expect(primary).not.toBe(rotated);
    expect(primary).not.toBe(wrong);
    expect(primary.length).toBeGreaterThanOrEqual(24);
    expect(/[A-Za-z]/.test(primary) && /\d/.test(primary)).toBe(true);
  });
});
