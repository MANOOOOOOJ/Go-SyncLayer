import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import type { DatabaseHealthState } from '@synclayer/shared';
import { PrismaClient } from '../generated/prisma/client.js';
import { env } from './env.js';

let pool: pg.Pool | null = null;
let client: PrismaClient | null = null;

/**
 * Lazily initializes the Prisma 7 client with the required PostgreSQL driver adapter.
 * Keeps Phase 1 startup healthy even before a local/managed database URL is configured.
 */
export function getPrismaClient(): PrismaClient {
  if (!env.isDatabaseConfigured) {
    throw new Error('DATABASE_URL is not configured. Add it to your .env file before querying the database.');
  }

  if (!client) {
    pool = new pg.Pool({
      connectionString: env.DATABASE_URL,
      max: 10,
      idleTimeoutMillis: 20_000,
      connectionTimeoutMillis: 30_000,
      keepAlive: true,
    });
    pool.on('error', (err) => {
      console.error('[db] Unexpected PostgreSQL pool error:', err.message);
    });
    const adapter = new PrismaPg(pool);
    client = new PrismaClient({ adapter });
  }

  return client;
}

export async function probeDatabaseHealth(): Promise<{
  state: DatabaseHealthState;
  note?: string;
}> {
  if (!env.isDatabaseConfigured) {
    return {
      state: 'unconfigured',
      note: 'DATABASE_URL not set yet (Phase 4 provisions PostgreSQL & migrations).',
    };
  }

  try {
    const db = getPrismaClient();
    await db.$queryRaw`SELECT 1`;
    return { state: 'up' };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown database error';
    return {
      state: 'down',
      note: message,
    };
  }
}

export async function disconnectDatabase(): Promise<void> {
  if (client) {
    await client.$disconnect();
    client = null;
  }
  if (pool) {
    await pool.end();
    pool = null;
  }
}
