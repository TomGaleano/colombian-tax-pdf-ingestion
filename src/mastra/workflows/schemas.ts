import { z } from 'zod';
import { EXTRACTION_ROUTES } from '../../domain/constants/taxonomy.js';
import {
  extractionResultSchema,
  normalizedTableSchema,
} from '../../domain/schemas/tax-record.schema.js';

/* ------------------------------ profile / classify ------------------------------ */

export const positionedTextItemSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
  text: z.string(),
});

export const profiledDocumentSchema = z.object({
  id: z.string().uuid(),
  filename: z.string(),
  sha256: z.string().length(64),
  storageReference: z.string(),
  pageCount: z.number().int(),
  fileSizeBytes: z.number().int(),
});

/**
 * Positioned items only needed by the native extractor. Carried once by the
 * profile step result (the deterministic source of truth) and read by
 * extraction steps via getStepResult('profile-pdf'); classification carries
 * only the derived signals so snapshots never persist raw geometry twice.
 */
export const pdfProfileSignalsSchema = z.object({
  hasTextLayer: z.boolean(),
  extractedTextChars: z.number().int(),
  textCharsPerPage: z.array(z.number().int()),
  printableTextRatio: z.number(),
  tableCandidates: z.number().int(),
  nativeParseConfidence: z.number(),
  requiresOcr: z.boolean(),
  errors: z.array(z.string()),
});

export const pdfProfileWithPagesSchema = pdfProfileSignalsSchema.extend({
  pages: z.array(z.array(positionedTextItemSchema)),
});

export const profileStepOutputSchema = z.object({
  ingestionRunId: z.string().uuid(),
  documentReference: z.string(),
  document: profiledDocumentSchema,
  profile: pdfProfileWithPagesSchema,
});

export const routeDecisionSchema = z.object({
  route: z.enum(EXTRACTION_ROUTES),
  confidence: z.number().min(0).max(1),
  thresholds: z.record(z.string(), z.number()),
  reasons: z.array(z.string()),
});

export const classifyStepOutputSchema = z.object({
  ingestionRunId: z.string().uuid(),
  documentReference: z.string(),
  document: profiledDocumentSchema,
  profile: pdfProfileSignalsSchema,
  decision: routeDecisionSchema,
});
export type ClassifyStepOutput = z.infer<typeof classifyStepOutputSchema>;

/* --------------------------- extraction branch outcome --------------------------- */

export const extractionOutcomeSchema = z.object({
  route: z.enum(EXTRACTION_ROUTES),
  /** Raw proposals produced on the chosen route; empty when quarantined. */
  results: z.array(extractionResultSchema),
  reviewMode: z.boolean(),
  reviewReasons: z.array(z.string()),
  notes: z.array(z.string()).default([]),
  modelInfo: z
    .object({
      modelName: z.string(),
      promptVersion: z.string(),
    })
    .nullable(),
});
export type ExtractionOutcome = z.infer<typeof extractionOutcomeSchema>;

/** Merged state after the routing branch: classification context plus outcome. */
export const mergedExtractionSchema = z.object({
  classify: classifyStepOutputSchema,
  outcome: extractionOutcomeSchema,
});
export type MergedExtraction = z.infer<typeof mergedExtractionSchema>;

/* ------------------------------- normalize / validate ---------------------------- */

export const normalizedTablesSchema = z.array(normalizedTableSchema);

export const normalizedStepOutputSchema = z.object({
  classify: classifyStepOutputSchema,
  outcome: extractionOutcomeSchema,
  normalized: z.object({
    tables: normalizedTablesSchema,
    normalizationErrors: z.array(
      z.object({ recordIndex: z.number().int(), reason: z.string() }),
    ),
  }),
});
export type NormalizedStepOutput = z.infer<typeof normalizedStepOutputSchema>;

export const validatedStepOutputSchema = z.object({
  ...normalizedStepOutputSchema.shape,
  validation: z.object({
    acceptedCount: z.number().int(),
    rejectedCount: z.number().int(),
    totalProposedRecords: z.number().int(),
    totalAcceptedRecords: z.number().int(),
    score: z.number(),
    publishable: z.boolean(),
    errorMessages: z.array(z.string()),
    warningMessages: z.array(z.string()),
  }),
});
export type ValidatedStepOutput = z.infer<typeof validatedStepOutputSchema>;

export const persistedStepOutputSchema = z.object({
  ...validatedStepOutputSchema.shape,
  persistence: z.object({
    persisted: z.boolean(),
    tableIds: z.array(z.string().uuid()),
    skippedReason: z.string().nullable(),
  }),
});
export type PersistedStepOutput = z.infer<typeof persistedStepOutputSchema>;

export const workflowResultSchema = z.object({
  ingestionRunId: z.string().uuid(),
  status: z.string(),
  selectedRoute: z.string().nullable(),
  validationScore: z.number().nullable(),
  counts: z.object({
    records: z.number().int(),
    accepted: z.number().int(),
    rejected: z.number().int(),
  }),
  reviewReasons: z.array(z.string()),
  failureReason: z.string().nullable(),
});
