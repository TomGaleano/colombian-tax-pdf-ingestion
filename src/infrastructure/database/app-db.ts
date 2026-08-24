import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { loadEnv } from '../../config/env';

export type AppDatabase = ReturnType<typeof createAppDb>;

let pool: Pool | null = null;

/**
 * Application-owned connection. All queries run inside the `app` schema via
 * table definitions, never touching Mastra-owned runtime tables.
 */
export function createAppDb(connectionString?: string) {
  const env = loadEnv();
  const url = connectionString ?? env.APP_DATABASE_URL;
  if (!pool || pool.options.connectionString !== url) {
    pool?.end();
    pool = new Pool({ connectionString: url, max: 5 });
  }
  return drizzle(pool, { casing: 'snake_case' });
}

export async function closeAppDb(): Promise<void> {
  await pool?.end();
  pool = null;
}
