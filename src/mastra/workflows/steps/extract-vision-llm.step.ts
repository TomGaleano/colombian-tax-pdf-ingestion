import { createStep } from '@mastra/core/workflows';
import { getEnv } from '../../../config/env.js';
import { classifyStepOutputSchema, extractionOutcomeSchema } from '../schemas.js';
import { getExtractionAdapter, AdapterNotConfiguredError } from '../../../infrastructure/llm/extraction-adapter.js';
import { readFixtureBytes, resolveFixturePath } from '../../../infrastructure/pdf/fixture-resolver.js';
import { renderPdfPages, selectPagesForVision } from '../../../infrastructure/pdf/pdf-renderer.js';
import { mapWithConcurrency } from '../../../infrastructure/llm/concurrency.js';
import { mergeExtractionResults } from '../../../domain/services/record-normalizer.service.js';
import { isPublishableProposal } from '../../../domain/services/tax-validation.service.js';
import type { RenderedPage } from '../../../infrastructure/pdf/pdf-renderer.js';
import type { ExtractionCallResult } from '../../../infrastructure/llm/extraction-adapter.js';

/**
 * Step 3c - vision_llm route.
 * Renders only the pages that need image transcription and asks a
 * vision-capable model for strict JSON proposals.
 *
 * Bottleneck mitigation (ADR 0008): pages are extracted with one bounded
 * model call each, run concurrently up to VISION_PAGE_CONCURRENCY instead of
 * one giant batched call; every call carries a timeout (LLM_TIMEOUT_MS) so a
 * hung provider cannot block the run forever; a page that yields zero records
 * gets exactly one retry; if the merged proposal still fails the
 * deterministic pre-check, one extra whole-document attempt is spent. The
 * authoritative pipeline gates still decide publication downstream.
 */
export const extractVisionLlmStep = createStep({
  id: 'extract-vision-llm',
  inputSchema: classifyStepOutputSchema,
  outputSchema: extractionOutcomeSchema,
  retries: 1,
  execute: async ({ inputData }) => {
    try {
      const bytes = await readFixtureBytes(inputData.documentReference);
      const selectedPages = selectPagesForVision(inputData.profile.textCharsPerPage);
      // Render only the pages we actually need.
      const pages = renderPdfPages(bytes, selectedPages);

      const adapter = getExtractionAdapter();
      const concurrency = getEnv().VISION_PAGE_CONCURRENCY;
      let totalAttempts = 0;

      const pageResults: ExtractionCallResult[] = await mapWithConcurrency(
        pages,
        concurrency,
        async (page: RenderedPage) => {
          let call = await adapter.extractFromImages({ pages: [page] });
          totalAttempts += 1;
          if (call.result.records.length === 0) {
            const retry = await adapter.extractFromImages({ pages: [page] });
            totalAttempts += 1;
            if (retry.result.records.length > 0) call = retry;
          }
          return call;
        },
      );

      let merged = mergeExtractionResults(pageResults.map(p => p.result));
      let model = pageResults[0]?.model ?? null;

      if (pages.length > 0 && !isPublishableProposal(merged)) {
        const retry = await adapter.extractFromImages({ pages });
        totalAttempts += 1;
        if (isPublishableProposal(retry.result)) {
          merged = retry.result;
          model = retry.model;
        }
      }

      return {
        route: 'vision_llm' as const,
        results: [merged],
        reviewMode: false,
        reviewReasons: [],
        notes: [
          `rendered pages ${pages.map(p => p.page).join(', ')} of ${resolveFixturePath(inputData.documentReference)}`,
          `vision extraction via ${model?.modelName ?? 'unknown'} (${totalAttempts} attempt${totalAttempts > 1 ? 's' : ''}, concurrency ${concurrency})`,
        ],
        modelInfo: model,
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
