import { z } from 'zod';
import { EXTRACTION_ROUTES, TABLE_TYPES } from '../../domain/constants/taxonomy.js';
import { extractedRecordProposalSchema } from '../../domain/schemas/tax-record.schema.js';

/* ------------------------------ profile / classify ------------------------------ */

export const profiledDocumentSchema = z.object({
  id: z.string().uuid(),
  filename: z.string(),
  sha256: z.string().length(64),
  storageReference: z.string(),
  pageCount: z.number().int(),
  fileSizeBytes: z.number().int(),
});

export const pdfProfileSignalsSchema = z.object({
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
});

export const profileStepOutputSchema = z.object({
  ingestionRunId: z.string().uuid(),
  documentReference: z.string(),
  document: profiledDocumentSchema,
  profile: pdfProfileSignalsSchema,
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
  results: z.array(
    z.object({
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
  ),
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

export const normalizedTablesSchema = z.array(
  z.object({
    sourceKey: z.string(),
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
    brackets: z.array(
      z.object({
        rangeOrder: z.number().int(),
        incomeLowerUvt: z.string().nullable(),
        incomeUpperUvt: z.string().nullable(),
        incomeLowerCop: z.string().nullable(),
        incomeUpperCop: z.string().nullable(),
        marginalRate: z.string().nullable(),
        baseDeductionUvt: z.string().nullable(),
        formulaText: z.string().nullable(),
        sourcePage: z.number().int(),
        sourceRow: z.string().nullable(),
        sourceEvidence: z.string(),
        rawText: z.string().nullable(),
      }),
    ),
    concepts: z.array(
      z.object({
        conceptName: z.string(),
        conceptCode: z.string().nullable(),
        filerType: z.string().nullable(),
        minBaseUvt: z.string().nullable(),
        minBaseCop: z.string().nullable(),
        rate: z.string().nullable(),
        legalArticle: z.string().nullable(),
        sourcePage: z.number().int(),
        sourceRow: z.string().nullable(),
        sourceEvidence: z.string(),
        rawText: z.string().nullable(),
      }),
    ),
  }),
);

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
