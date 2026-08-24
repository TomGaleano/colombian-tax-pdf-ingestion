import { PostgresStore } from '@mastra/pg';
import { getEnv } from '../config/env.js';

/**
 * Mastra runtime storage (workflow snapshots, traces, schedules).
 *
 * Uses the dedicated MASTRA_DATABASE_URL so Mastra-owned tables never share
 * ownership with application tax tables. In this deployment both URLs point to
 * one PostgreSQL instance; isolation is by schema (see ADR 0006).
 */
export function createMastraStorage() {
  const env = getEnv();
  return new PostgresStore({
    id: 'mastra-storage',
    connectionString: env.MASTRA_DATABASE_URL,
  });
}
