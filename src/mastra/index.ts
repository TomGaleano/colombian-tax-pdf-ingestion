import { Mastra } from '@mastra/core';
import { SimpleAuth } from '@mastra/core/server';
import { getEnv } from '../config/env.js';
import { createObservability } from '../config/observability.js';
import { createAppDb } from '../infrastructure/database/app-db.js';
import { recoverStaleRunningRuns } from '../infrastructure/database/repositories/ingestion-run.repository.js';
import { createMastraStorage } from './storage.js';
import { ingestTaxDocumentWorkflow } from './workflows/ingest-tax-document.workflow.js';
import { batchIngestDocumentsWorkflow } from './workflows/batch-ingest-documents.workflow.js';
import { healthRoute } from './routes/health.route.js';
import {
  getTaxTableRoute,
  listTaxTableBracketsRoute,
  listTaxTablesRoute,
} from './routes/tax-tables.route.js';
import { listWithholdingConceptsRoute } from './routes/withholding-concepts.route.js';
import { createIngestionRoute, getIngestionRoute } from './routes/ingestion.route.js';
import {
  createBatchIngestionRoute,
  getBatchIngestionRoute,
} from './routes/ingestion-batch.route.js';
import { errorHandlerMiddleware } from './middleware/error-handler.middleware.js';
import { requestIdMiddleware } from './middleware/request-id.middleware.js';

const env = getEnv();

export const mastra = new Mastra({
  storage: createMastraStorage(),
  workflows: { ingestTaxDocumentWorkflow, batchIngestDocumentsWorkflow },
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
        '/v1/health',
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
      createBatchIngestionRoute,
      getBatchIngestionRoute,
    ],
    build: {
      openAPIDocs: true,
      swaggerUI: true,
    },
  },
});

/**
 * Crash recovery sweep: runs stranded in queued/running by a crashed worker
 * are marked failed so they cannot strand forever. Runs on boot and then
 * periodically. Skipped under tests (module import must stay side-effect free)
 * and the timer is unref'd so builds/dev restarts exit cleanly.
 */
const RECOVERY_INTERVAL_MS = 15 * 60_000;
const STALE_RUN_MINUTES = 120;

async function recoverStaleRunsSweep(): Promise<void> {
  try {
    const recovered = await recoverStaleRunningRuns(createAppDb(), STALE_RUN_MINUTES);
    if (recovered.length > 0) {
      console.warn('[recovery] marked stale ingestion runs as failed', { count: recovered.length });
    }
  } catch (error) {
    console.error('[recovery] stale run sweep failed', {
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

const isTestRuntime = process.env.NODE_ENV === 'test' || process.env.VITEST === 'true';
if (!isTestRuntime) {
  void recoverStaleRunsSweep();
  setInterval(() => void recoverStaleRunsSweep(), RECOVERY_INTERVAL_MS).unref();
}
