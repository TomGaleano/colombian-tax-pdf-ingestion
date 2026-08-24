import { createStep } from '@mastra/core/workflows';
import { classifyStepOutputSchema, extractionOutcomeSchema, type ExtractionOutcome } from '../schemas.js';
import type { PdfProfileResult } from '../../../infrastructure/pdf/pdf-profiler.js';
import { extractTablesNatively } from '../../../infrastructure/pdf/native-extractor.js';

/**
 * Step 3a - Native route.
 * Deterministic table reconstruction from positioned text items; no model use.
 * The positioned items are read once from the profile step result instead of
 * being duplicated through classification snapshots.
 */
export const extractNativeStep = createStep({
  id: 'extract-native',
  inputSchema: classifyStepOutputSchema,
  outputSchema: extractionOutcomeSchema,
  execute: async ({ inputData, getStepResult }): Promise<ExtractionOutcome> => {
    const profileResult = getStepResult<{ profile: PdfProfileResult }>('profile-pdf');
    const native = extractTablesNatively({ pages: profileResult.profile.pages });

    if (native.results.length === 0) {
      return {
        route: 'native',
        results: [],
        reviewMode: true,
        reviewReasons: [
          'native parser produced zero records',
          ...native.notes,
          ...inputData.decision.reasons,
        ],
        notes: native.notes,
        modelInfo: null,
      };
    }

    return {
      route: 'native',
      results: native.results,
      reviewMode: false,
      reviewReasons: [],
      notes: native.notes,
      modelInfo: null,
    };
  },
});
