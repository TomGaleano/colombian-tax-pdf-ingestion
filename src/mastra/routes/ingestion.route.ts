import { z } from 'zod';
import { registerApiRoute } from '@mastra/core/server';
import { createAppDb } from '../../infrastructure/database/app-db.js';
import {
  attachMastraRunId,
  createIngestionRun,
  finalizeIngestionRun,
  getIngestionRunWithDocument,
} from '../../infrastructure/database/repositories/ingestion-run.repository.js';
import { wrapApiRoute } from '../middleware/error-handler.middleware.js';
import { ApiValidationError, assertValidApiKey } from '../middleware/error-handler.middleware.js';
import { parseJsonBody, parseParams } from './route-helpers.js';

const ingestBodySchema = z.object({
  documentReference: z
    .string()
    .trim()
    .regex(
      /^fixture:\/\/[A-Za-z0-9][A-Za-z0-9._-]*\.pdf$/,
      'must be a fixture:// reference to a bundled PDF, e.g. "fixture://01-native-clean.pdf"',
    ),
});

const ingestionIdParam = z.object({ ingestionId: z.uuid() });

/**
 * POST /v1/ingestions - API-key protected. Creates a durable ingestion run and
 * kicks off the Mastra workflow in the background; responds 202 immediately.
 */
const createIngestionRouteRaw = registerApiRoute('/v1/ingestions', {
  method: 'POST',
  requiresAuth: false,
  openapi: {
    summary: 'Start ingesting a tax-table PDF',
    description:
      'Queues asynchronous extraction of the referenced document. Requires the X-API-Key header.',
    tags: ['Ingestions'],
    responses: {
      202: { description: 'Ingestion accepted and queued' },
      400: { description: 'Invalid request body' },
      401: { description: 'Missing or invalid API key' },
    },
  },
  handler: async c => {
    assertValidApiKey(c.req.header('x-api-key'));

    const body = await parseJsonBody(c, ingestBodySchema);
    const db = createAppDb();
    const run = await createIngestionRun(db, null);

    try {
      const mastra = c.get('mastra');
      const workflow = mastra.getWorkflow('ingestTaxDocumentWorkflow');
      const workflowRun = await workflow.createRun();
      await attachMastraRunId(db, run.id, workflowRun.runId);

      // Fire-and-forget: the durable ingestion_runs row tracks progress, so
      // the HTTP response must not wait for the full pipeline.
      void workflowRun
        .start({
          inputData: {
            ingestionRunId: run.id,
            documentReference: body.documentReference,
          },
        })
        .catch(async error => {
          console.error('[api] ingestion workflow crashed', { ingestionRunId: run.id, error });
          await finalizeIngestionRun(db, run.id, {
            status: 'failed',
            failureReason:
              error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500),
          });
        });
    } catch (error) {
      await finalizeIngestionRun(db, run.id, {
        status: 'failed',
        failureReason: error instanceof Error ? error.message.slice(0, 500) : String(error),
      });
      throw error;
    }

    return c.json({ ingestionId: run.id, status: 'accepted' }, 202);
  },
});

export const createIngestionRoute = wrapApiRoute(createIngestionRouteRaw);


/**
 * GET /v1/ingestions/:ingestionId - API-key protected run status with safe
 * diagnostics. Never exposes prompts or provider credentials.
 */
const getIngestionRouteRaw = registerApiRoute('/v1/ingestions/:ingestionId', {
  method: 'GET',
  requiresAuth: false,
  openapi: {
    summary: 'Get ingestion run status',
    tags: ['Ingestions'],
    responses: {
      200: { description: 'Current ingestion state' },
      400: { description: 'Invalid id' },
      404: { description: 'Unknown ingestion' },
    },
  },
  handler: async c => {
    assertValidApiKey(c.req.header('x-api-key'));

    const { ingestionId } = await parseParams(c, ingestionIdParam);
    const db = createAppDb();
    const row = await getIngestionRunWithDocument(db, ingestionId);
    if (!row) throw new ApiValidationError('Ingestion not found', 404);

    const { run, document } = row;
    return c.json({
      id: run.id,
      status: run.status,
      selectedRoute: run.selectedRoute,
      routeConfidence: run.routeConfidence === null ? null : Number(run.routeConfidence),
      validationScore: run.validationScore === null ? null : Number(run.validationScore),
      parserVersion: run.parserVersion,
      promptVersion: run.promptVersion,
      modelName: run.modelName,
      counts: {
        records: run.recordCount,
        accepted: run.acceptedCount,
        rejected: run.rejectedCount,
      },
      failureReason: run.failureReason,
      reviewReasons: run.reviewReasons ?? [],
      stepErrors: run.stepErrors ?? {},
      trace: { mastraRunId: run.mastraRunId },
      document: document
        ? {
            id: document.id,
            filename: document.filename,
            sha256: document.sha256,
            pageCount: document.pageCount,
            storageReference: document.storageReference,
          }
        : null,
      startedAt: run.startedAt,
      completedAt: run.completedAt,
    });
  },
});

export const getIngestionRoute = wrapApiRoute(getIngestionRouteRaw);

