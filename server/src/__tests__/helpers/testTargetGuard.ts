import crypto from 'node:crypto';

export const SYNTHETIC_EMAIL_DOMAIN = '@synclayer-test.local';
export const TEST_TARGET_ALLOWLIST_ENV = 'SYNCLAYER_ALLOWED_TEST_DB_HOSTS';

const PROD_MARKER_RE = /(^|[./_-])prod(uction)?([./_-]|$)/i;
const ALLOWED_ENTRY_RE = /^[a-z0-9.-]+(?::[0-9]{1,5})?(?:\/[a-z0-9_-]+)?$/;

export interface TestDbGuardOptions {
  nodeEnv?: string;
  databaseUrl?: string;
  directUrl?: string;
  allowlist?: string;
}

export interface ParsedAllowedTarget {
  hostPort: string;
  host: string;
  port: string;
  dbName: string | null;
}

export interface VerifiedTestDbTarget {
  checkedUrls: number;
  allowlistEntries: number;
}

/**
 * Parses and strictly validates `SYNCLAYER_ALLOWED_TEST_DB_HOSTS`.
 * Accepts comma-separated exact entries of the form `hostname`, `hostname:port`,
 * `hostname/dbname`, or `hostname:port/dbname`.
 * Fails closed on missing/empty values, wildcards, schemes, credentials, or production markers.
 */
export function parseAllowedTestDbTargets(raw: string | undefined): ParsedAllowedTarget[] {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new Error(
      `Test DB guard refused execution: ${TEST_TARGET_ALLOWLIST_ENV} is missing or empty.`,
    );
  }

  const parts = raw.split(',').map((entry) => entry.trim().toLowerCase());
  const parsed: ParsedAllowedTarget[] = [];

  for (const entry of parts) {
    if (!entry) {
      throw new Error(
        `Test DB guard refused execution: ${TEST_TARGET_ALLOWLIST_ENV} contains an empty entry.`,
      );
    }
    if (
      entry.includes('*') ||
      entry.includes('://') ||
      entry.includes('@') ||
      entry.includes('?') ||
      entry.includes('#')
    ) {
      throw new Error(
        `Test DB guard refused execution: ${TEST_TARGET_ALLOWLIST_ENV} contains an invalid entry (wildcards, schemes, credentials, and query strings are prohibited).`,
      );
    }
    if (!ALLOWED_ENTRY_RE.test(entry)) {
      throw new Error(
        `Test DB guard refused execution: ${TEST_TARGET_ALLOWLIST_ENV} contains a malformed host/database entry.`,
      );
    }

    const slashIdx = entry.indexOf('/');
    const hostPort = slashIdx === -1 ? entry : entry.slice(0, slashIdx);
    const dbName = slashIdx === -1 ? null : entry.slice(slashIdx + 1);
    const colonIdx = hostPort.lastIndexOf(':');
    const host = colonIdx === -1 ? hostPort : hostPort.slice(0, colonIdx);
    const port = colonIdx === -1 ? '' : hostPort.slice(colonIdx + 1);

    if (port) {
      const portNum = Number(port);
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
        throw new Error(
          `Test DB guard refused execution: ${TEST_TARGET_ALLOWLIST_ENV} contains an invalid port.`,
        );
      }
    }

    if (PROD_MARKER_RE.test(host) || (dbName && PROD_MARKER_RE.test(dbName))) {
      throw new Error(
        `Test DB guard refused execution: ${TEST_TARGET_ALLOWLIST_ENV} cannot allowlist a production-like target.`,
      );
    }

    parsed.push({ hostPort, host, port, dbName });
  }

  if (parsed.length === 0) {
    throw new Error(
      `Test DB guard refused execution: ${TEST_TARGET_ALLOWLIST_ENV} has no valid entries.`,
    );
  }

  return parsed;
}

function assertSingleUrlAllowed(
  rawUrl: string,
  label: 'DATABASE_URL' | 'DIRECT_URL',
  allowlist: ParsedAllowedTarget[],
): void {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(`Test DB guard refused execution: ${label} is not a valid URL.`);
  }

  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error(
      `Test DB guard refused execution: ${label} must use postgres:// or postgresql://.`,
    );
  }

  const host = url.hostname.toLowerCase();
  const port = url.port;
  const dbName = url.pathname.replace(/^\/+/, '').toLowerCase();

  if (!host || !dbName) {
    throw new Error(
      `Test DB guard refused execution: ${label} is missing hostname or database name.`,
    );
  }

  if (PROD_MARKER_RE.test(host) || PROD_MARKER_RE.test(dbName)) {
    throw new Error(
      `Test DB guard refused execution: ${label} matches a prohibited production-like target.`,
    );
  }

  const matched = allowlist.some((entry) => {
    if (entry.host !== host) return false;
    if (entry.port && entry.port !== port) return false;
    if (entry.dbName !== null && entry.dbName !== dbName) return false;
    return true;
  });

  if (!matched) {
    throw new Error(
      `Test DB guard refused execution: ${label} target is not explicitly allowlisted by ${TEST_TARGET_ALLOWLIST_ENV}.`,
    );
  }
}

/**
 * Fail-closed guard invoked by EVERY live integration suite before creating a Prisma client,
 * opening a PostgreSQL pool, or registering synthetic fixtures.
 * Never includes raw connection strings, usernames, passwords, or query strings in errors.
 */
export function assertAllowedTestDatabase(options: TestDbGuardOptions = {}): VerifiedTestDbTarget {
  const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV ?? 'test';
  if (nodeEnv === 'production') {
    throw new Error('Test DB guard refused execution: NODE_ENV=production is prohibited.');
  }

  const allowlist = parseAllowedTestDbTargets(
    options.allowlist !== undefined
      ? options.allowlist
      : process.env[TEST_TARGET_ALLOWLIST_ENV],
  );

  const databaseUrl = (options.databaseUrl ?? process.env.DATABASE_URL ?? '').trim();
  if (!databaseUrl) {
    throw new Error('Test DB guard refused execution: DATABASE_URL is missing or empty.');
  }
  assertSingleUrlAllowed(databaseUrl, 'DATABASE_URL', allowlist);
  let checkedUrls = 1;

  const directUrl = (options.directUrl ?? process.env.DIRECT_URL ?? '').trim();
  if (directUrl) {
    assertSingleUrlAllowed(directUrl, 'DIRECT_URL', allowlist);
    checkedUrls += 1;
  }

  return { checkedUrls, allowlistEntries: allowlist.length };
}

/**
 * Enforces that all synthetic test accounts remain strictly under `@synclayer-test.local`.
 */
export function assertSyntheticTestEmail(email: string): string {
  const normalized = email.trim().toLowerCase();
  if (!normalized.endsWith(SYNTHETIC_EMAIL_DOMAIN) || normalized.length <= SYNTHETIC_EMAIL_DOMAIN.length) {
    throw new Error(
      `Synthetic identity guard refused email outside ${SYNTHETIC_EMAIL_DOMAIN}.`,
    );
  }
  return normalized;
}

export function createSyntheticTestEmail(prefix: string): string {
  const safePrefix =
    prefix
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'user';
  return assertSyntheticTestEmail(`${safePrefix}-${crypto.randomUUID()}${SYNTHETIC_EMAIL_DOMAIN}`);
}

const syntheticPasswordCache = new Map<string, string>();

/**
 * Centralized ephemeral per-process synthetic passwords isolated from real credentials
 * and environment secrets. Satisfies SyncLayer's password policy (8-128 chars, letter + digit).
 */
export function getSyntheticTestPassword(
  variant: 'primary' | 'rotated' | 'wrong' = 'primary',
): string {
  let cached = syntheticPasswordCache.get(variant);
  if (!cached) {
    cached = `SynTest_${variant}_${crypto.randomBytes(16).toString('base64url')}!9a`;
    syntheticPasswordCache.set(variant, cached);
  }
  return cached;
}

/**
 * Helper to derive a synthetic pg.Client connection string after confirming the target passes
 * `assertAllowedTestDatabase()` — avoids accidental connections to unverified URLs.
 */
export function getVerifiedDirectPgConnectionString(): string {
  assertAllowedTestDatabase();
  const raw = (process.env.DIRECT_URL || process.env.DATABASE_URL || '').trim();
  const u = new URL(raw);
  if (u.searchParams.get('sslmode') === 'require' && !u.searchParams.has('uselibpqcompat')) {
    u.searchParams.set('sslmode', 'verify-full');
  }
  return u.toString();
}
