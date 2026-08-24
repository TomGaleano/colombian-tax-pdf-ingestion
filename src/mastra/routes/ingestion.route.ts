import { z } from 'zod';
import { registerApiRoute } from '@mastra/core/server';
import { getEnv } from '../../config/env.js';
import { createAppDb } from '../../infrastructure/database/app-db.js';
import {
  attachMastraRunId,
  countActiveIngestionRuns,
  createIngestionRun,
  findIngestionRunByIdempotencyKey,
  finalizeIngestionRun,
  getIngestionRunWithDocument,
} from '../../infrastructure/database/repositories/ingestion-run.repository.js';
import { wrapApiRoute } from '../middleware/error-handler.middleware.js';
import { ApiValidationError, assertValidApiKey } from '../middleware/error-handler.middleware.js';
import { parseJsonBody, parseParams } from './route-helpers.js';
import { assertQueueHasCapacity, assertWithinRateLimit } from '../ingestion-limits.js';

const ingestBodySchema = z.object({
  documentReference: z
    .string()
    .trim()
    .regex(
      /^fixture:\/\/[A-Za-z0-9][A-Za-z0-9._-]*\.pdf$/,
      'must be a fixture:// reference to a bundled PDF, e.g. "fixture://01-native-clean.pdf"',
    ),
});

const idempotencyKeySchema = z
  .string()
  .trim()
  .min(8)
  .max(128)
  .regex(/^[A-Za-z0-9._-]+$/, 'Key must be URL-safe (A-Za-z0-9 . _ -)');

const ingestionIdParam = z.object({ ingestionId: z.uuid() });

/**
 * POST /v1/ingestions - API-key protected. Creates a durable ingestion run and
 * kicks off the Mastra workflow in the background; responds 202 immediately.
 *
 * Admission: a per-key sliding window (default 60/min) and a global in-process
 * concurrency slot (default 2, see ADR 0002/0008) reject overloads with 429.
 *
 * Idempotency: sending `Idempotency-Key: <key>` binds the run to the key, so a
 * network-retried POST returns the original run instead of duplicating
 * expensive LLM work.
 */
const createIngestionRouteRaw = registerApiRoute('/v1/ingestions', {
  method: 'POST',
  requiresAuth: false,
  openapi: {
    summary: 'Start ingesting a tax-table PDF',
    description:
      'Queues asynchronous extraction of the referenced document. Requires the X-API-Key header. ' +
      'Send an optional Idempotency-Key header to make retries safe.',
    tags: ['Ingestions'],
    parameters: [
      { name: 'Idempotency-Key', in: 'header', schema: { type: 'string' }, required: false },
      { name: 'X-API-Key', in: 'header', schema: { type: 'string' }, required: true },
    ],
    responses: {
      202: { description: 'Ingestion accepted and queued' },
      400: { description: 'Invalid request body' },
      401: { description: 'Missing or invalid API key' },
      429: { description: 'Rate limit exceeded or ingestion concurrency cap reached' },
    },
  },
  handler: async c => {
    assertValidApiKey(c.req.header('x-api-key'));

    const body = await parseJsonBody(c, ingestBodySchema);
    const idempotencyHeader = c.req.header('idempotency-key');
    let idempotencyKey: string | null = null;
    if (idempotencyHeader !== undefined && idempotencyHeader !== null && idempotencyHeader.length > 0) {
      const parsed = idempotencyKeySchema.safeParse(idempotencyHeader);
      if (!parsed.success) {
        throw new ApiValidationError(
          'Invalid Idempotency-Key header',
          400,
          parsed.error.issues.map(i => ({ path: i.path.join('.'), message: i.message })),
        );
      }
      idempotencyKey = parsed.data;
    }

    const db = createAppDb();

    // Idempotent replay: the original run's id is returned, no new work starts.
    if (idempotencyKey) {
      const existing = await findIngestionRunByIdempotencyKey(db, idempotencyKey);
      if (existing) {
        return c.json(
          {
            ingestionId: existing.id,
            status: existing.status === 'queued' ? 'accepted' : existing.status,
            reused: true,
          },
          202,
        );
      }
    }

    // Admission control: per-key request budget first (cheap, in-memory),
    // then the durable queue-depth cap. Idempotent replays above bypass both.
    assertWithinRateLimit(c.req.header('x-api-key') ?? '');
    assertQueueHasCapacity(await countActiveIngestionRuns(db), getEnv().INGESTION_CONCURRENCY);

    let run;
    try {
      run = await createIngestionRun(db, { idempotencyKey });
    } catch (error) {
      // Lost the insert race: another process/service instance created the
      // same idempotency key first. Return that run instead.
      if (idempotencyKey) {
        const raced = await findIngestionRunByIdempotencyKey(db, idempotencyKey);
        if (raced) {
          return c.json(
            { ingestionId: raced.id, status: raced.status === 'queued' ? 'accepted' : raced.status, reused: true },
            202,
          );
        }
      }
      throw error;
    }

    try {
      const mastra = c.get('mastra');
      const workflow = mastra.getWorkflow('ingestTaxDocumentWorkflow');
      const workflowRun = await workflow.createRun();
      await attachMastraRunId(db, run.id, workflowRun.runId);

      // Fire-and-forget via the API designed for this: startAsync returns
      // immediately with the runId while the workflow executes in the
      // background (internal catch, no unhandled rejection).
      await workflowRun.startAsync({
        inputData: {
          ingestionRunId: run.id,
          documentReference: body.documentReference,
        },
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
