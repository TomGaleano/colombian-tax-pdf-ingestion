import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';

/**
 * Resets the `app` schema and re-applies migrations. Mastra-owned tables are
 * never touched: only the application schema is dropped.
 */
export async function resetTestDatabase(connectionString?: string): Promise<Pool> {
  const url = connectionString ?? process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL is required for integration tests');
  const pool = new Pool({ connectionString: url, max: 5 });
  await pool.query('DROP SCHEMA IF EXISTS app CASCADE');
  // Drizzle keeps its applied-migrations journal in the `drizzle` schema; drop
  // it too so migrations are genuinely re-applied from an empty state.
  await pool.query('DROP SCHEMA IF EXISTS drizzle CASCADE');
  const migrationsFolder = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../src/infrastructure/database/migrations',
  );
  await migrate(drizzle(pool), { migrationsFolder });
  return pool;
}
