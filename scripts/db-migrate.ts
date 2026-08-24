import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Pool } from 'pg';

const url = process.env.APP_DATABASE_URL ?? process.env.TEST_DATABASE_URL;

if (!url) {
  console.error('Set APP_DATABASE_URL (or TEST_DATABASE_URL) before running migrations.');
  process.exit(1);
}

const migrationsFolder = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../src/infrastructure/database/migrations',
);

const pool = new Pool({ connectionString: url, max: 1 });

try {
  await migrate(drizzle(pool), { migrationsFolder });
  console.log(`Migrations applied to ${url.replace(/:\/\/[^@]*@/, '://***@')}`);
} finally {
  await pool.end();
}
