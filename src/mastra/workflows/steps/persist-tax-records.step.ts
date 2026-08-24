import { createStep } from '@mastra/core/workflows';
import { createAppDb } from '../../../infrastructure/database/app-db.js';
import { replaceDocumentTables } from '../../../infrastructure/database/repositories/tax-table.repository.js';
import { validatedStepOutputSchema, persistedStepOutputSchema } from '../schemas.js';

/**
 * Step 6 - Persist.
 * Upserts only validated records through the idempotent replace policy.
 * Quarantined or invalid results never reach the database.
 */
export const persistTaxRecordsStep = createStep({
  id: 'persist-tax-records',
  inputSchema: validatedStepOutputSchema,
  outputSchema: persistedStepOutputSchema,
  execute: async ({ inputData }) => {
    const { classify, outcome, validation } = inputData;

    const shouldPersist =
      !outcome.reviewMode && validation.publishable && inputData.normalized.tables.length > 0;

    if (!shouldPersist) {
      return {
        ...inputData,
        persistence: {
          persisted: false,
          tableIds: [],
          skippedReason: outcome.reviewMode
            ? 'document quarantined for manual review'
            : 'validation did not clear the publish threshold',
        },
      };
    }

    const db = createAppDb();
    const report = await import('../../../domain/services/tax-validation.service.js').then(m =>
      m.validateNormalizedTables(inputData.normalized.tables as never),
    );

    const tableIds = await replaceDocumentTables(
      db,
      classify.document.id,
      report.accepted.map(a => a.table),
    );

    return {
      ...inputData,
      persistence: {
        persisted: true,
        tableIds,
        skippedReason: null,
      },
    };
  },
});
