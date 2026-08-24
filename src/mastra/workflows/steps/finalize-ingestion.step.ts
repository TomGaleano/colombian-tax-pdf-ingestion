import { createStep } from '@mastra/core/workflows';
import { PARSER_VERSION } from '../../../domain/constants/taxonomy.js';
import { createAppDb } from '../../../infrastructure/database/app-db.js';
import { finalizeIngestionRun } from '../../../infrastructure/database/repositories/ingestion-run.repository.js';
import { persistedStepOutputSchema, workflowResultSchema } from '../schemas.js';

/**
 * Step 7 - Finalize.
 * Marks terminal status, stores counters, confidence, model info and failure
 * reasons on the durable ingestion run.
 */
export const finalizeIngestionStep = createStep({
  id: 'finalize-ingestion',
  inputSchema: persistedStepOutputSchema,
  outputSchema: workflowResultSchema,
  execute: async ({ inputData }) => {
    const db = createAppDb();
    const { classify, outcome, validation, persistence } = inputData;

    const proposedRecords = validation.totalProposedRecords;
    const rejectedRows = proposedRecords - validation.totalAcceptedRecords;
    const hasIssues =
      outcome.reviewMode ||
      !validation.publishable ||
      !persistence.persisted ||
      inputData.normalized.normalizationErrors.length > 0;

    let status: 'succeeded' | 'partial' | 'manual_review' | 'failed';
    if (outcome.reviewMode) {
      status = 'manual_review';
    } else if (!persistence.persisted && validation.rejectedCount > 0 && validation.acceptedCount === 0) {
      status = 'manual_review';
    } else if (!persistence.persisted) {
      status = 'failed';
    } else if (
      hasIssues &&
      (inputData.normalized.normalizationErrors.length > 0 || validation.warningMessages.length > 0)
    ) {
      status = 'partial';
    } else {
      status = 'succeeded';
    }

    const reviewReasons = [
      ...(outcome.reviewMode ? outcome.reviewReasons : []),
      ...(!outcome.reviewMode && !validation.publishable ? validation.errorMessages : []),
      ...(!persistence.persisted && persistence.skippedReason
        ? [persistence.skippedReason]
        : []),
    ];

    await finalizeIngestionRun(db, classify.ingestionRunId, {
      status,
      selectedRoute: outcome.route,
      routeConfidence: classify.decision.confidence.toFixed(4),
      parserVersion: PARSER_VERSION,
      promptVersion: outcome.modelInfo?.promptVersion ?? null,
      modelName: outcome.modelInfo?.modelName ?? null,
      validationScore: validation.score.toFixed(4),
      recordCount: proposedRecords,
      acceptedCount: validation.publishable && persistence.persisted ? validation.totalAcceptedRecords : 0,
      rejectedCount: status === 'succeeded' ? rejectedRows : proposedRecords,
      failureReason:
        status === 'failed'
          ? (validation.errorMessages[0] ?? 'ingestion did not complete')
          : null,
      reviewReasons,
      stepErrors: Object.fromEntries(
        inputData.normalized.normalizationErrors.map(e => [`record[${e.recordIndex}]`, e.reason]),
      ),
    });

    return {
      ingestionRunId: classify.ingestionRunId,
      status,
      selectedRoute: outcome.route,
      validationScore: validation.score,
      counts: {
        records: proposedRecords,
        accepted: validation.publishable && persistence.persisted ? validation.totalAcceptedRecords : 0,
        rejected: status === 'succeeded' ? rejectedRows : proposedRecords,
      },
      reviewReasons,
      failureReason: status === 'failed' ? (validation.errorMessages[0] ?? null) : null,
    };
  },
});
