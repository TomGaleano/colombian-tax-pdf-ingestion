import { createStep } from '@mastra/core/workflows';
import { normalizeExtractionResults } from '../../../domain/services/record-normalizer.service.js';
import { buildTableSourceKey } from '../../../domain/services/record-normalizer.service.js';
import type { TableMetadata } from '../../../domain/schemas/tax-record.schema.js';
import { mergedExtractionSchema, normalizedStepOutputSchema } from '../schemas.js';

/**
 * Step 4 - Normalize.
 * Deterministic conversion of proposals: Colombian number formats, percent to
 * decimal rates (19% -> 0.19), "en adelante" upper bounds to NULL. Raw
 * evidence is preserved untouched.
 */
export const normalizeTaxRecordsStep = createStep({
  id: 'normalize-tax-records',
  inputSchema: mergedExtractionSchema,
  outputSchema: normalizedStepOutputSchema,
  execute: async ({ inputData }) => {
    const { tables, normalizationErrors } = normalizeExtractionResults(inputData.outcome.results);

    // Merge results that belong to the same logical table (same source key).
    const merged = new Map<string, (typeof tables)[number]>();
    for (const table of tables) {
      const existing = merged.get(table.sourceKey);
      if (!existing) {
        merged.set(table.sourceKey, table);
        continue;
      }
      // Prefer metadata that carries more declared information.
      existing.metadata = mergeTableMetadata(existing.metadata, table.metadata);
      existing.brackets.push(...table.brackets);
      existing.concepts.push(...table.concepts);
    }

    // Renumber bracket range orders per merged table so ordering stays valid.
    for (const table of merged.values()) {
      table.brackets.sort((a, b) => a.rangeOrder - b.rangeOrder);
      table.brackets.forEach((bracket, index) => {
        bracket.rangeOrder = index;
      });
    }

    return {
      classify: inputData.classify,
      outcome: inputData.outcome,
      normalized: {
        tables: [...merged.values()].map(t => ({ ...t, sourceKey: t.sourceKey || buildTableSourceKey(t.metadata) })),
        normalizationErrors,
      },
    };
  },
});

/** Declared values win; nulls never overwrite information. */
function mergeTableMetadata(base: TableMetadata, extra: TableMetadata): TableMetadata {
  return {
    tableType: extra.tableType ?? base.tableType,
    name: extra.name ?? base.name,
    legalBasis: extra.legalBasis ?? base.legalBasis,
    decreeResolucion: extra.decreeResolucion ?? base.decreeResolucion,
    taxYear: extra.taxYear ?? base.taxYear,
    uvtValueCop: extra.uvtValueCop ?? base.uvtValueCop,
    effectiveFrom: extra.effectiveFrom ?? base.effectiveFrom,
    effectiveTo: extra.effectiveTo ?? base.effectiveTo,
  };
}
