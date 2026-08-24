import { createStep } from '@mastra/core/workflows';
import { eq } from 'drizzle-orm';
import { classifyRoute } from '../../../domain/services/route-classifier.service.js';
import type { DocumentProfile } from '../../../domain/schemas/tax-record.schema.js';
import { createAppDb } from '../../../infrastructure/database/app-db.js';
import { sourceDocuments } from '../../../infrastructure/database/schema/index.js';
import { classifyStepOutputSchema } from '../schemas.js';

/**
 * Step 2 - Classify route.
 * Deterministic decision from stored signals; records thresholds and rationale
 * so the choice is explainable after the fact. Only derived signals (no raw
 * positioned items) travel through this step: extraction steps re-read the
 * positioned items from the profile step result.
 */
export const classifyRouteStep = createStep({
  id: 'classify-route',
  inputSchema: classifyStepOutputSchema.omit({ decision: true }),
  outputSchema: classifyStepOutputSchema,
  execute: async ({ inputData }) => {
    const profile: DocumentProfile = {
      documentId: inputData.document.id,
      filename: inputData.document.filename,
      sha256: inputData.document.sha256,
      pageCount: inputData.document.pageCount,
      fileSizeBytes: inputData.document.fileSizeBytes,
      hasTextLayer: inputData.profile.hasTextLayer,
      extractedTextChars: inputData.profile.extractedTextChars,
      textCharsPerPage: inputData.profile.textCharsPerPage,
      printableTextRatio: inputData.profile.printableTextRatio,
      tableCandidates: inputData.profile.tableCandidates,
      nativeParseConfidence: inputData.profile.nativeParseConfidence,
      requiresOcr: inputData.profile.requiresOcr,
      errors: inputData.profile.errors,
    };

    const decision = classifyRoute(profile);
    const db = createAppDb();

    await db
      .update(sourceDocuments)
      .set({
        extractionRoute: decision.route,
        extractionConfidence: decision.confidence.toFixed(4),
      })
      .where(eq(sourceDocuments.id, inputData.document.id));

    return {
      ...inputData,
      decision,
    };
  },
});
