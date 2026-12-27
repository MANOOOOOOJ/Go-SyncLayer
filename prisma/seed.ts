/**
 * Phase 1 seed script stub.
 * Full idempotent demo seed (users, Design Lab, Project Alpha, Study Group,
 * Creative Board, starter canvas objects, and activity logs) will be wired in Phase 4
 * once PostgreSQL is provisioned and initial migrations are applied.
 */
import 'dotenv/config';

async function main(): Promise<void> {
  if (!process.env.DATABASE_URL) {
    console.warn('[seed] DATABASE_URL is not configured. Skipping database seed.');
    return;
  }

  console.info('[seed] Seed skeleton ready — full demo data seeding activates in Phase 4.');
}

main().catch((error) => {
  console.error('[seed] Failed:', error);
  process.exit(1);
});
