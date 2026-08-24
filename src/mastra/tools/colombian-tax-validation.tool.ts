import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import {
  meetsPublishThreshold,
  validateNormalizedTables,
} from '../../domain/services/tax-validation.service.js';
import type { NormalizedTable } from '../../domain/schemas/tax-record.schema.js';

export const validationInput = z.object({
  tables: z.array(
    z.object({
      sourceKey: z.string(),
      metadata: z.record(z.string(), z.unknown()),
      brackets: z.array(z.record(z.string(), z.unknown())),
      concepts: z.array(z.record(z.string(), z.unknown())),
    }),
  ),
});

export const validationOutput = z.object({
  acceptedCount: z.number().int(),
  rejectedCount: z.number().int(),
  score: z.number(),
  publishable: z.boolean(),
  errors: z.array(z.string()),
  warnings: z.array(z.string()),
});

/** Deterministic Colombian tax validation gate - models cannot bypass this. */
export const colombianTaxValidationTool = createTool({
  id: 'colombian-tax-validation',
  description:
    'Runs deterministic domain validation over normalized tables: bounds, ordering, overlap, rates, provenance and UVT consistency.',
  inputSchema: validationInput,
  outputSchema: validationOutput,
  execute: async (input: {
    tables: Array<{
      sourceKey: string;
      metadata: Record<string, unknown>;
      brackets: Array<Record<string, unknown>>;
      concepts: Array<Record<string, unknown>>;
    }>;
  }) => {
    const report = validateNormalizedTables(input.tables as unknown as NormalizedTable[]);
    return {
      acceptedCount: report.accepted.length,
      rejectedCount: report.rejected.length,
      score: report.score,
      publishable:
        report.rejected.length === 0 && meetsPublishThreshold(report.score) && report.accepted.length > 0,
      errors: report.rejected.flatMap(r => r.errors.map(e => `${r.table.sourceKey}: ${e.message}`)),
      warnings: report.accepted.flatMap(a => a.warnings.map(w => `${a.table.sourceKey}: ${w.message}`)),
    };
  },
});
