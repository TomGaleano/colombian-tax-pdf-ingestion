import { createStep, createWorkflow } from '@mastra/core/workflows';
import { z } from 'zod';
import { getEnv } from '../../config/env.js';
import { createAppDb } from '../../infrastructure/database/app-db.js';
import { finalizeIngestionRun } from '../../infrastructure/database/repositories/ingestion-run.repository.js';
import { clampBatchConcurrency } from '../ingestion-limits.js';
import { workflowResultSchema } from './schemas.js';
import { profilePdfStepInput } from './steps/profile-pdf.step.js';

export const batchIngestInputSchema = z.object({
  batchRunId: z.string().uuid(),
  concurrency: z.number().int().min(1),
  items: z.array(profilePdfStepInput).min(1),
});

export type BatchIngestInput = z.infer<typeof batchIngestInputSchema>;
export type BatchItemResult = z.infer<typeof workflowResultSchema>;

/**
 * Deterministic parent status from per-item outcomes (ADR 0009):
 * every item failed -> 'failed', some failed -> 'partial', otherwise
 * 'manual_review' when any item needs review, else 'succeeded'.
 */
export function deriveBatchStatus(
  results: BatchItemResult[],
): 'succeeded' | 'partial' | 'failed' | 'manual_review' {
  const statuses = results.map(result => result.status);
  const failed = statuses.filter(status => status === 'failed').length;
  if (failed === statuses.length) return 'failed';
  if (failed > 0) return 'partial';
  return statuses.includes('manual_review') ? 'manual_review' : 'succeeded';
}

function failedItemResult(ingestionRunId: string, failureReason: string): BatchItemResult {
  return {
    ingestionRunId,
    status: 'failed',
    selectedRoute: null,
    validationScore: null,
    counts: { records: 0, accepted: 0, rejected: 0 },
    reviewReasons: [],
    failureReason,
  };
}

/**
 * Foreach body: runs one document through the traditional ingestion workflow.
 *
 * The single-document pipeline is invoked exactly as the API route and the
 * fixture script do - createRun + start - so every durability property of
 * POST /v1/ingestions applies per item. The try/catch is the isolation
 * boundary for the batch: Mastra's foreach kills its queue when a child entry
 * fails, so this step never rethrows. Hard failures finalize the child run row
 * as 'failed' and surface in the item result instead.
 */
export const ingestOneDocumentStep = createStep({
  id: 'ingest-one-document',
  inputSchema: profilePdfStepInput,
  outputSchema: workflowResultSchema,
  execute: async ({ inputData, mastra }) => {
    const { ingestionRunId, documentReference } = inputData;
    try {
      const workflow = mastra.getWorkflow('ingestTaxDocumentWorkflow');
      const run = await workflow.createRun();
      const outcome = await run.start({ inputData: { ingestionRunId, documentReference } });
      const output = (outcome as { result?: BatchItemResult }).result;
      if (!output) {
        throw new Error(`workflow ended with status ${String(outcome.status)} and no result`);
      }
      return output;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failureReason = `batch item failed: ${message}`.slice(0, 500);
      try {
        await finalizeIngestionRun(createAppDb(), ingestionRunId, {
          status: 'failed',
          failureReason,
        });
      } catch {
        // The DB is unreachable; the stale-run recovery sweep will reap the row.
      }
      return failedItemResult(ingestionRunId, failureReason);
    }
  },
});

/**
 * Pass-through epilogue: derives and persists the parent batch status once
 * every foreach iteration reached a terminal state. Returning the array keeps
 * the collected per-item results as the workflow output.
 */
const finalizeBatchStep = createStep({
  id: 'finalize-batch',
  inputSchema: z.array(workflowResultSchema),
  outputSchema: z.array(workflowResultSchema),
  execute: async ({ inputData, getInitData }) => {
    const { batchRunId } = getInitData<BatchIngestInput>();
    const status = deriveBatchStatus(inputData);
    await finalizeIngestionRun(createAppDb(), batchRunId, {
      status,
      failureReason: status === 'failed' ? 'every document in the batch failed' : null,
    });
    return inputData;
  },
});

/**
 * Parallel batch ingestion: foreach item in the submitted list, invoke the
 * traditional single-document pipeline. Concurrency is resolved per run from
 * the workflow input (graphs are shared across runs, so a static value could
 * not vary per request) and clamped against the global pipeline budget.
 */
export const batchIngestDocumentsWorkflow = createWorkflow({
  id: 'batch-ingest-documents',
  inputSchema: batchIngestInputSchema,
  outputSchema: z.array(workflowResultSchema),
})
  .map(async ({ inputData }) => inputData.items)
  .foreach(ingestOneDocumentStep, {
    concurrency: ({ getInitData }) =>
      clampBatchConcurrency(
        (getInitData() as BatchIngestInput).concurrency,
        getEnv().INGESTION_CONCURRENCY,
      ),
  })
  .then(finalizeBatchStep)
  .commit();
