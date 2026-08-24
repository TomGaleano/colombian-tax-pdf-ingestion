import { createStep } from '@mastra/core/workflows';
import { classifyStepOutputSchema, extractionOutcomeSchema, type ExtractionOutcome } from '../schemas.js';
import { extractTablesNatively } from '../../../infrastructure/pdf/native-extractor.js';

/**
 * Step 3a - Native route.
 * Deterministic table reconstruction from positioned text items; no model use.
 */
export const extractNativeStep = createStep({
  id: 'extract-native',
  inputSchema: classifyStepOutputSchema,
  outputSchema: extractionOutcomeSchema,
  execute: async ({ inputData }): Promise<ExtractionOutcome> => {
    const native = extractTablesNatively({ pages: inputData.profile.pages });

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
