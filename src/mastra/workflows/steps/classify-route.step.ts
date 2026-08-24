import { createStep } from '@mastra/core/workflows';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { classifyRoute } from '../../../domain/services/route-classifier.service.js';
import type { DocumentProfile } from '../../../domain/schemas/tax-record.schema.js';
import { createAppDb } from '../../../infrastructure/database/app-db.js';
import { sourceDocuments } from '../../../infrastructure/database/schema/index.js';

export const classifyRouteStepInput = z.object({
  ingestionRunId: z.string().uuid(),
  documentReference: z.string(),
  document: z.object({
    id: z.string().uuid(),
    filename: z.string(),
    sha256: z.string().length(64),
    storageReference: z.string(),
    pageCount: z.number().int(),
    fileSizeBytes: z.number().int(),
  }),
  profile: z.object({
    hasTextLayer: z.boolean(),
    extractedTextChars: z.number().int(),
    textCharsPerPage: z.array(z.number().int()),
    printableTextRatio: z.number(),
    tableCandidates: z.number().int(),
    nativeParseConfidence: z.number(),
    requiresOcr: z.boolean(),
    errors: z.array(z.string()),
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
  }),
});

/**
 * Step 2 - Classify route.
 * Deterministic decision from stored signals; records thresholds and rationale
 * so the choice is explainable after the fact.
 */
export const classifyRouteStep = createStep({
  id: 'classify-route',
  inputSchema: classifyRouteStepInput,
  outputSchema: classifyRouteStepInput.extend({
    decision: z.object({
      route: z.enum(['native', 'text_llm', 'vision_llm', 'manual_review']),
      confidence: z.number(),
      thresholds: z.record(z.string(), z.number()),
      reasons: z.array(z.string()),
    }),
  }),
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
