import { createStep } from '@mastra/core/workflows';
import { classifyStepOutputSchema, extractionOutcomeSchema } from '../schemas.js';
import { getExtractionAdapter, AdapterNotConfiguredError } from '../../../infrastructure/llm/extraction-adapter.js';
import { isPublishableProposal } from '../../../domain/services/tax-validation.service.js';

/**
 * Step 3b - text_llm route.
 * Native text extraction followed by a low-cost structured-output model that
 * emits strict JSON proposals with per-row evidence. One bounded retry is
 * spent when the deterministic pre-check cannot accept the first proposal.
 */
export const normalizeTextLlmStep = createStep({
  id: 'normalize-text-llm',
  inputSchema: classifyStepOutputSchema,
  outputSchema: extractionOutcomeSchema,
  execute: async ({ inputData }) => {
    const sourceText = inputData.profile.pages
      .map((items, index) =>
        `<page number="${index + 1}">\n${items.map(i => i.text).join(' ')}\n</page>`,
      )
      .join('\n');

    try {
      const adapter = getExtractionAdapter();
      let call = await adapter.extractFromText({ sourceText });
      let attempts = 1;
      if (!isPublishableProposal(call.result)) {
        const retry = await adapter.extractFromText({ sourceText });
        attempts = 2;
        if (isPublishableProposal(retry.result)) call = retry;
      }

      return {
        route: 'text_llm' as const,
        results: [call.result],
        reviewMode: false,
        reviewReasons: [],
        notes: [`text_llm extraction via ${call.model.modelName} (${attempts} attempt${attempts > 1 ? 's' : ''})`],
        modelInfo: call.model,
      };
    } catch (error) {
      const reason =
        error instanceof AdapterNotConfiguredError
          ? error.message
          : `text_llm extraction failed: ${(error as Error).message.slice(0, 300)}`;
      return {
        route: 'text_llm' as const,
        results: [],
        reviewMode: true,
        reviewReasons: [reason],
        notes: [],
        modelInfo: null,
      };
    }
  },
});
