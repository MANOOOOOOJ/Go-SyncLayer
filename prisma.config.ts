import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    // Empty fallback lets `prisma generate` and `prisma validate` succeed before a local DB is provisioned.
    // Runtime queries and `prisma migrate` require a real PostgreSQL DATABASE_URL in `.env`.
    url: process.env.DATABASE_URL ?? '',
  },
});
