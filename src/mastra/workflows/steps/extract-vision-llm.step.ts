import { createStep } from '@mastra/core/workflows';
import { classifyStepOutputSchema, extractionOutcomeSchema } from '../schemas.js';
import { getExtractionAdapter, AdapterNotConfiguredError } from '../../../infrastructure/llm/extraction-adapter.js';
import { readFixtureBytes, resolveFixturePath } from '../../../infrastructure/pdf/fixture-resolver.js';
import { renderPdfPages, selectPagesForVision } from '../../../infrastructure/pdf/pdf-renderer.js';
import { isPublishableProposal } from '../../../domain/services/tax-validation.service.js';

/**
 * Step 3c - vision_llm route.
 * Renders only the pages that need image transcription and asks a
 * vision-capable model for strict JSON proposals.
 *
 * Vision reads are stochastic, so a proposal that fails the deterministic
 * pre-check triggers exactly one retry with the same rendered pages. The
 * authoritative pipeline gates still decide publication downstream.
 */
export const extractVisionLlmStep = createStep({
  id: 'extract-vision-llm',
  inputSchema: classifyStepOutputSchema,
  outputSchema: extractionOutcomeSchema,
  execute: async ({ inputData }) => {
    try {
      const bytes = await readFixtureBytes(inputData.documentReference);
      const selectedPages = selectPagesForVision(inputData.profile.textCharsPerPage);
      // Render only the pages we actually need.
      const pages = renderPdfPages(bytes, selectedPages);

      const adapter = getExtractionAdapter();
      let call = await adapter.extractFromImages({ pages });
      let attempts = 1;
      if (!isPublishableProposal(call.result)) {
        const retry = await adapter.extractFromImages({ pages });
        attempts = 2;
        if (isPublishableProposal(retry.result)) call = retry;
      }

      return {
        route: 'vision_llm' as const,
        results: [call.result],
        reviewMode: false,
        reviewReasons: [],
        notes: [
          `rendered pages ${pages.map(p => p.page).join(', ')} of ${resolveFixturePath(inputData.documentReference)}`,
          `vision extraction via ${call.model.modelName} (${attempts} attempt${attempts > 1 ? 's' : ''})`,
        ],
        modelInfo: call.model,
      };
    } catch (error) {
      const reason =
        error instanceof AdapterNotConfiguredError
          ? error.message
          : `vision extraction failed: ${(error as Error).message.slice(0, 300)}`;
      return {
        route: 'vision_llm' as const,
        results: [],
        reviewMode: true,
        reviewReasons: [reason],
        notes: [],
        modelInfo: null,
      };
    }
  },
});
