import { createStep } from '@mastra/core/workflows';
import { classifyStepOutputSchema, extractionOutcomeSchema } from '../schemas.js';

/**
 * Step 3d - manual_review path.
 * Documents the classifier could not trust. Stores evidence and failure
 * reasons; no tax records are ever published from this branch.
 */
export const quarantineStep = createStep({
  id: 'quarantine-manual-review',
  inputSchema: classifyStepOutputSchema,
  outputSchema: extractionOutcomeSchema,
  execute: async ({ inputData }) => {
    return {
      route: 'manual_review' as const,
      results: [],
      reviewMode: true,
      reviewReasons: [
        `routed to manual_review by deterministic classifier`,
        ...inputData.decision.reasons,
      ],
      notes: [],
      modelInfo: null,
    };
  },
});
