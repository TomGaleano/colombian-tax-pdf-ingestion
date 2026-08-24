import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { TABLE_TYPES } from '../../domain/constants/taxonomy.js';
import { extractedRecordProposalSchema } from '../../domain/schemas/tax-record.schema.js';
import {
  getExtractionAdapter,
} from '../../infrastructure/llm/extraction-adapter.js';

const structuredExtractionInput = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('text'),
    sourceText: z.string().min(1),
  }),
  z.object({
    mode: z.literal('vision'),
    pages: z.array(
      z.object({
        page: z.number().int(),
        base64: z.string(),
        width: z.number(),
        height: z.number(),
      }),
    ),
  }),
]);

export const structuredExtractionOutput = z.object({
  result: z.object({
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
  modelName: z.string(),
  promptVersion: z.string(),
});

/** LLM/vision structured extraction - the text_llm and vision_llm routes. */
export const structuredExtractionTool = createTool({
  id: 'structured-extraction',
  description:
    'Sends source text or page images to the configured model and returns a strict-JSON table proposal with per-row evidence.',
  inputSchema: structuredExtractionInput,
  outputSchema: structuredExtractionOutput,
  execute: async (
    input:
      | { mode: 'text'; sourceText: string }
      | { mode: 'vision'; pages: Array<{ page: number; base64: string; width: number; height: number }> },
  ) => {
    const adapter = getExtractionAdapter();
    if (input.mode === 'text') {
      const call = await adapter.extractFromText({ sourceText: input.sourceText });
      return { result: call.result, modelName: call.model.modelName, promptVersion: call.model.promptVersion };
    }
    const call = await adapter.extractFromImages({ pages: input.pages });
    return {
      result: call.result,
      modelName: call.model.modelName,
      promptVersion: call.model.promptVersion,
    };
  },
});
