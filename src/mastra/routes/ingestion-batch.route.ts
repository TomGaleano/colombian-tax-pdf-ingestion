import { z } from 'zod';
import { registerApiRoute } from '@mastra/core/server';
import { MAX_BATCH_SIZE, MAX_BATCH_CONCURRENCY } from '../../domain/constants/taxonomy.js';
import { getEnv } from '../../config/env.js';
import { createAppDb } from '../../infrastructure/database/app-db.js';
import { FixtureResolutionError, resolveFixturePath } from '../../infrastructure/pdf/fixture-resolver.js';
import {
  attachMastraRunId,
  createBatchRunWithItems,
  finalizeIngestionRun,
  findIngestionRunByIdempotencyKey,
  getIngestionRunWithDocument,
  listIngestionRunsByBatch,
  countReservedPipelineSlots,
} from '../../infrastructure/database/repositories/ingestion-run.repository.js';
import { wrapApiRoute } from '../middleware/error-handler.middleware.js';
import { ApiValidationError, assertValidApiKey } from '../middleware/error-handler.middleware.js';
import { parseJsonBody, parseParams } from './route-helpers.js';
import {
  assertBatchWithinCapacity,
  assertWithinRateLimit,
  clampBatchConcurrency,
} from '../ingestion-limits.js';

const documentReferenceSchema = z
  .string()
  .trim()
  .regex(
    /^fixture:\/\/[A-Za-z0-9][A-Za-z0-9._-]*\.pdf$/,
    'must be a fixture:// reference to a bundled PDF, e.g. "fixture://01-native-clean.pdf"',
  );

const batchBodySchema = z.object({
  documents: z.array(documentReferenceSchema).min(1).max(MAX_BATCH_SIZE),
  concurrency: z.number().int().min(1).max(MAX_BATCH_CONCURRENCY).optional(),
});

const idempotencyKeySchema = z
  .string()
  .trim()
  .min(8)
  .max(128)
  .regex(/^[A-Za-z0-9._-]+$/, 'Key must be URL-safe (A-Za-z0-9 . _ -)');

/**
 * Rejects the whole request when any reference cannot resolve to a bundled
 * fixture: a bad reference must fail fast at submission (400) instead of
 * burning a durable child run mid-batch.
 */
function assertAllReferencesResolvable(documents: string[]): void {
  const unresolvable: Array<{ documentReference: string; reason: string }> = [];
  for (const documentReference of documents) {
    try {
      resolveFixturePath(documentReference);
    } catch (error) {
      const reason =
        error instanceof FixtureResolutionError ? error.message : String(error);
      unresolvable.push({ documentReference, reason });
    }
  }
  if (unresolvable.length > 0) {
    throw new ApiValidationError('One or more document references are not resolvable fixtures', 400, {
      documents: unresolvable,
    });
  }
}

interface BatchReplay {
  id: string;
  status: string;
}

/** Resolves an insert race to the winning batch, or rethrows the original error. */
async function replayOrRethrow(
  db: ReturnType<typeof createAppDb>,
  key: string,
  error: unknown,
): Promise<BatchReplay> {
  const raced = await findIngestionRunByIdempotencyKey(db, key);
  if (!raced) throw error;
  return { id: raced.id, status: raced.status === 'queued' ? 'accepted' : raced.status };
}

/**
 * POST /v1/ingestions/batch - API-key protected. Creates one parent run and
 * one queued child run per document in a single transaction, then kicks off
 * the foreach-driven batch workflow in the background; responds 202 with the
 * per-document ingestion ids immediately.
 *
 * Admission: same per-key sliding window as single ingestions; the batch then
 * reserves its (clamped) foreach concurrency against the global pipeline
 * budget - standalone runs count one slot each, active batches their declared
 * concurrency. Over budget requests are rejected with 429.
 */
const createBatchIngestionRouteRaw = registerApiRoute('/v1/ingestions/batch', {
  method: 'POST',
  requiresAuth: false,
  openapi: {
    summary: 'Start ingesting a batch of tax-table PDFs in parallel',
    description:
      'Queues asynchronous extraction of every referenced document through one foreach workflow. ' +
      'Requires the X-API-Key header. Send an optional Idempotency-Key header to make retries safe.',
    tags: ['Ingestions'],
    parameters: [
      { name: 'Idempotency-Key', in: 'header', schema: { type: 'string' }, required: false },
      { name: 'X-API-Key', in: 'header', schema: { type: 'string' }, required: true },
    ],
    responses: {
      202: { description: 'Batch accepted; per-document ingestion ids are returned' },
      400: { description: 'Invalid request body or unresolvable document reference' },
      401: { description: 'Missing or invalid API key' },
      429: { description: 'Rate limit exceeded or pipeline budget exhausted' },
    },
  },
  handler: async c => {
    assertValidApiKey(c.req.header('x-api-key'));

    const body = await parseJsonBody(c, batchBodySchema);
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

    // Fail fast before any durable state exists.
    assertAllReferencesResolvable(body.documents);

    const db = createAppDb();

    if (idempotencyKey) {
      const existing = await findIngestionRunByIdempotencyKey(db, idempotencyKey);
      if (existing) {
        return c.json(
          {
            batchId: existing.id,
            status: existing.status === 'queued' ? 'accepted' : existing.status,
            reused: true,
          },
          202,
        );
      }
    }

    assertWithinRateLimit(c.req.header('x-api-key') ?? '');

    const concurrency = clampBatchConcurrency(body.concurrency, getEnv().INGESTION_CONCURRENCY);
    const { standalone, batchSlots } = await countReservedPipelineSlots(db);
    assertBatchWithinCapacity(standalone + batchSlots, concurrency, getEnv().INGESTION_CONCURRENCY);

    let batch;
    try {
      batch = await createBatchRunWithItems(db, {
        documentReferences: body.documents,
        concurrency,
        idempotencyKey,
      });
    } catch (error) {
      // Lost the insert race on the unique idempotency key: replay that batch.
      if (idempotencyKey) {
        const raced = await replayOrRethrow(db, idempotencyKey, error);
        return c.json({ batchId: raced.id, status: raced.status, reused: true }, 202);
      }
      throw error;
    }

    try {
      const mastra = c.get('mastra');
      const workflow = mastra.getWorkflow('batchIngestDocumentsWorkflow');
      const workflowRun = await workflow.createRun();
      await attachMastraRunId(db, batch.parent.id, workflowRun.runId);

      // Fire-and-forget: startAsync returns once the run is registered while
      // items execute in the background up to `concurrency` pipelines at a time.
      await workflowRun.startAsync({
        inputData: {
          batchRunId: batch.parent.id,
          concurrency,
          items: body.documents.map((documentReference, index) => ({
            ingestionRunId: batch.items[index]!.id,
            documentReference,
          })),
        },
      });
    } catch (error) {
      for (const item of [batch.parent, ...batch.items]) {
        await finalizeIngestionRun(db, item.id, {
          status: 'failed',
          failureReason: error instanceof Error ? error.message.slice(0, 500) : String(error),
        });
      }
      throw error;
    }

    return c.json(
      {
        batchId: batch.parent.id,
        status: 'accepted',
        concurrency,
        items: body.documents.map((documentReference, index) => ({
          ingestionId: batch.items[index]!.id,
          documentReference,
        })),
      },
      202,
    );
  },
});

export const createBatchIngestionRoute = wrapApiRoute(createBatchIngestionRouteRaw);

/**
 * GET /v1/ingestions/batches/:batchId - API-key protected aggregate view:
 * parent status plus safe per-document diagnostics for every child run.
 */
const getBatchIngestionRouteRaw = registerApiRoute('/v1/ingestions/batches/:batchId', {
  method: 'GET',
  requiresAuth: false,
  openapi: {
    summary: 'Get batch ingestion status',
    tags: ['Ingestions'],
    responses: {
      200: { description: 'Current batch state with per-document children' },
      400: { description: 'Invalid id' },
      404: { description: 'Unknown batch' },
    },
  },
  handler: async c => {
    assertValidApiKey(c.req.header('x-api-key'));

    const { batchId } = await parseParams(c, z.object({ batchId: z.uuid() }));
    const db = createAppDb();
    const row = await getIngestionRunWithDocument(db, batchId);
    if (!row || row.run.runKind !== 'batch') {
      throw new ApiValidationError('Batch not found', 404);
    }

    const children = await listIngestionRunsByBatch(db, row.run.id);
    const byStatus = children.reduce<Record<string, number>>((acc, child) => {
      acc[child.status] = (acc[child.status] ?? 0) + 1;
      return acc;
    }, {});

    return c.json({
      id: row.run.id,
      status: row.run.status,
      concurrency: row.run.batchConcurrency,
      counts: {
        documents: children.length,
        byStatus,
        records: children.reduce((sum, child) => sum + child.recordCount, 0),
        accepted: children.reduce((sum, child) => sum + child.acceptedCount, 0),
        rejected: children.reduce((sum, child) => sum + child.rejectedCount, 0),
      },
      failureReason: row.run.failureReason,
      startedAt: row.run.startedAt,
      completedAt: row.run.completedAt,
      trace: { mastraRunId: row.run.mastraRunId },
      items: children.map(child => ({
        ingestionId: child.id,
        status: child.status,
        selectedRoute: child.selectedRoute,
        counts: {
          records: child.recordCount,
          accepted: child.acceptedCount,
          rejected: child.rejectedCount,
        },
        failureReason: child.failureReason,
        reviewReasons: child.reviewReasons ?? [],
        documentId: child.documentId,
      })),
    });
  },
});

export const getBatchIngestionRoute = wrapApiRoute(getBatchIngestionRouteRaw);
