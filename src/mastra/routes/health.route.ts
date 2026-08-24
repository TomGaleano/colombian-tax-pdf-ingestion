import { sql } from 'drizzle-orm';
import { registerApiRoute } from '@mastra/core/server';
import { createAppDb } from '../../infrastructure/database/app-db.js';

/**
 * GET /v1/health - public liveness/readiness probe with database connectivity.
 *
 * Note: the Mastra platform registers its own built-in GET /health
 * ({ success: true }) ahead of every custom route, so a richer readiness probe
 * cannot live at that exact path. Liveness stays on the platform endpoint;
 * application/database readiness is served here.
 */
export const healthRoute = registerApiRoute('/v1/health', {
  method: 'GET',
  requiresAuth: false,
  openapi: {
    summary: 'Readiness check (application database connectivity)',
    description: 'Returns service readiness and application database connectivity.',
    tags: ['System'],
    responses: {
      200: {
        description: 'Service ready (database reachable)',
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
