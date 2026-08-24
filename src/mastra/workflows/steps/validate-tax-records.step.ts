import { createStep } from '@mastra/core/workflows';
import {
  meetsPublishThreshold,
  validateNormalizedTables,
} from '../../../domain/services/tax-validation.service.js';
import type { NormalizedTable } from '../../../domain/schemas/tax-record.schema.js';
import { normalizedStepOutputSchema, validatedStepOutputSchema } from '../schemas.js';

/**
 * Step 5 - Validate and reconcile.
 * Deterministic domain validation; the authoritative gate. Reconciles proposed
 * record counts against accepted counts and quarantines anything insufficient.
 */
export const validateTaxRecordsStep = createStep({
  id: 'validate-tax-records',
  inputSchema: normalizedStepOutputSchema,
  outputSchema: validatedStepOutputSchema,
  execute: async ({ inputData }) => {
    const tables = inputData.normalized.tables as unknown as NormalizedTable[];
    const report = validateNormalizedTables(tables);

    const publishable =
      !inputData.outcome.reviewMode &&
      report.accepted.length > 0 &&
      report.rejected.length === 0 &&
      meetsPublishThreshold(report.score) &&
      inputData.normalized.normalizationErrors.length === 0;

    return {
      ...inputData,
      validation: {
        acceptedCount: report.accepted.length,
        rejectedCount: report.rejected.length,
        totalProposedRecords: report.totalProposedRecords,
        totalAcceptedRecords: report.totalAcceptedRecords,
        score: report.score,
        publishable,
        errorMessages: report.rejected.flatMap(r =>
          r.errors.map(e => `${r.table.sourceKey}/${e.field}: ${e.message}`),
        ),
        warningMessages: report.accepted.flatMap(a =>
          a.warnings.map(w => `${a.table.sourceKey}/${w.field}: ${w.message}`),
        ),
      },
    };
  },
});
