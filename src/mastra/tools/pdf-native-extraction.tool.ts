import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { TABLE_TYPES } from '../../domain/constants/taxonomy.js';
import { extractedRecordProposalSchema } from '../../domain/schemas/tax-record.schema.js';
import { extractTablesNatively } from '../../infrastructure/pdf/native-extractor.js';

export const nativeExtractionInput = z.object({
  pages: z.array(
    z.array(
      z.object({
        x: z.number(),
        y: z.number(),
        width: z.number(),
        height: z.number(),
        text: z.string(),
      }),
    ),
  ),
});

export const nativeExtractionOutput = z.object({
  results: z.array(
    z.object({
      metadata: z.object({
        tableType: z.enum(TABLE_TYPES),
        name: z.string().nullable(),
        legalBasis: z.string().nullable(),
        decreeResolucion: z.string().nullable(),
        taxYear: z.number().int().nullable(),
        uvtValueCop: z.string().nullable(),
        effectiveFrom: z.string().nullable(),
        effectiveTo: z.string().nullable(),
      }),
      records: z.array(extractedRecordProposalSchema),
    }),
  ),
  notes: z.array(z.string()),
});

/** Deterministic native table parser - the `native` route extractor. */
export const pdfNativeExtractionTool = createTool({
  id: 'pdf-native-extraction',
  description:
    'Reconstructs tax-table rows from positioned PDF text items without any model involvement.',
  inputSchema: nativeExtractionInput,
  outputSchema: nativeExtractionOutput,
  execute: async (input: { pages: Array<Array<{ x: number; y: number; width: number; height: number; text: string }>> }) => {
    const output = extractTablesNatively({ pages: input.pages });
    return { results: output.results, notes: output.notes };
  },
});
