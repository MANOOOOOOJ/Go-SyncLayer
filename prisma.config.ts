import 'dotenv/config';
import { defineConfig } from 'prisma/config';

function resolveMigrationUrl(): string {
  const raw = process.env.DIRECT_URL || process.env.DATABASE_URL || '';
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    // Neon serverless instances can take >5s to wake from idle; give migrations a generous timeout.
    if (!parsed.searchParams.has('connect_timeout')) {
      parsed.searchParams.set('connect_timeout', '30');
    }
    return parsed.toString();
  } catch {
    return raw;
  }
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    // Prefer DIRECT_URL (unpooled) for Prisma migrations when using PgBouncer / Neon pooling.
    // Empty fallback lets `prisma generate` and `prisma validate` succeed before a DB is provisioned.
    url: resolveMigrationUrl(),
  },
});
