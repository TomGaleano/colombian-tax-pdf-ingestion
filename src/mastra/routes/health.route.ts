import { sql } from 'drizzle-orm';
import { registerApiRoute } from '@mastra/core/server';
import { createAppDb } from '../../infrastructure/database/app-db.js';

/**
 * GET /health - public liveness/readiness probe.
 * Reports application-database connectivity so evaluators can distinguish an
 * API problem from a database problem.
 */
export const healthRoute = registerApiRoute('/health', {
  method: 'GET',
  requiresAuth: false,
  openapi: {
    summary: 'Health check',
    description: 'Returns service liveness and application database connectivity.',
    tags: ['System'],
    responses: {
      200: {
        description: 'Service healthy (database reachable)',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                status: { type: 'string' },
                database: { type: 'string' },
                timestamp: { type: 'string' },
              },
            },
          },
        },
      },
      503: { description: 'Database unreachable' },
    },
  },
  handler: async c => {
    let database = 'up';
    try {
      const db = createAppDb();
      await db.execute(sql`select 1`);
    } catch {
      database = 'down';
    }
    const status = database === 'up' ? 'ok' : 'degraded';
    return c.json(
      { status, database, timestamp: new Date().toISOString() },
      status === 'ok' ? 200 : 503,
    );
  },
});
