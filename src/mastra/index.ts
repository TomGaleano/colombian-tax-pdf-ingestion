import { Mastra } from '@mastra/core';
import { SimpleAuth } from '@mastra/core/server';
import { getEnv } from '../config/env.js';
import { createObservability } from '../config/observability.js';
import { createMastraStorage } from './storage.js';
import { ingestTaxDocumentWorkflow } from './workflows/ingest-tax-document.workflow.js';
import { healthRoute } from './routes/health.route.js';
import {
  getTaxTableRoute,
  listTaxTableBracketsRoute,
  listTaxTablesRoute,
} from './routes/tax-tables.route.js';
import { listWithholdingConceptsRoute } from './routes/withholding-concepts.route.js';
import { createIngestionRoute, getIngestionRoute } from './routes/ingestion.route.js';
import { errorHandlerMiddleware } from './middleware/error-handler.middleware.js';
import { requestIdMiddleware } from './middleware/request-id.middleware.js';

const env = getEnv();

export const mastra = new Mastra({
  storage: createMastraStorage(),
  workflows: { ingestTaxDocumentWorkflow },
  observability: createObservability(),
  server: {
    // Global request pipeline for custom routes.
    middleware: [requestIdMiddleware, errorHandlerMiddleware],
    // Protects built-in workflow endpoints (/api/workflows/*) with the same
    // ingestion API key; evaluator-facing GETs and API docs stay public.
    auth: new SimpleAuth({
      tokens: { [env.INGESTION_API_KEY]: { id: 'operator', name: 'operator' } },
      headers: 'X-API-Key',
      public: [
        '/health',
        '/api/openapi.json',
        '/swagger-ui',
        ['/v1/tax-tables', 'GET'],
        ['/v1/tax-tables/:tableId', 'GET'],
        ['/v1/tax-tables/:tableId/brackets', 'GET'],
        ['/v1/withholding-concepts', 'GET'],
      ],
    }),
    apiRoutes: [
      healthRoute,
      listTaxTablesRoute,
      getTaxTableRoute,
      listTaxTableBracketsRoute,
      listWithholdingConceptsRoute,
      createIngestionRoute,
      getIngestionRoute,
    ],
    build: {
      openAPIDocs: true,
      swaggerUI: true,
    },
  },
});
