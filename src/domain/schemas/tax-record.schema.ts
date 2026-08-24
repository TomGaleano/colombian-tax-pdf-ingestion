import { z } from 'zod';
import { EXTRACTION_ROUTES, FILER_TYPES, TABLE_TYPES } from '../constants/taxonomy';

/** Canonical decimal string: optional integer part, dot fraction, no exponent, non-negative. */
export const canonicalDecimal = z
  .string()
  .regex(/^\d+(\.\d+)?$/, 'must be a canonical non-negative decimal (e.g. "1700" or "0.19")');

/** Raw model/deterministic extraction proposal. Numeric values stay strings to
 * preserve source precision; they must pass through normalization before use.
 * Colombian formats ("1.700,00", "19 %"), unit suffixes ("4 UVT"), and
 * open-bound markers are tolerated here.
 */
export const looseNumericText = z
  .string()
  .trim()
  .min(1)
  .refine(
    value =>
      /^[\d.,\s$\u00A0%]+(\s*(?:UVT|COP))?$/i.test(value) ||
      /^(?:en\s+adelante|and\s+above|open[-\s]?ended)$/i.test(value),
    'must contain a number with an optional UVT/COP unit or an open-bound marker',
  );

export const bracketProposalSchema = z.object({
  kind: z.literal('bracket'),
  tableType: z.enum(TABLE_TYPES),
  taxYear: z.number().int().min(1990).max(2100).nullable(),
  filingStatus: z.string().trim().nullable(),
  incomeLowerUvt: looseNumericText.nullable(),
  incomeUpperUvt: looseNumericText.nullable(),
  incomeLowerCop: looseNumericText.nullable(),
  incomeUpperCop: looseNumericText.nullable(),
  marginalRate: looseNumericText.nullable(),
  baseDeductionUvt: looseNumericText.nullable(),
  formulaText: z.string().trim().nullable(),
  sourcePage: z.number().int().positive(),
  sourceRow: z.string().trim().nullable(),
  sourceEvidence: z.string().trim().min(1),
  rawText: z.string().nullable(),
});

export const conceptProposalSchema = z.object({
  kind: z.literal('withholding_concept'),
  tableType: z.enum(TABLE_TYPES),
  taxYear: z.number().int().min(1990).max(2100).nullable(),
  conceptName: z.string().trim().min(1),
  conceptCode: z.string().trim().nullable(),
  filerType: z.enum(FILER_TYPES).nullable(),
  minBaseUvt: looseNumericText.nullable(),
  minBaseCop: looseNumericText.nullable(),
  rate: looseNumericText.nullable(),
  legalArticle: z.string().trim().nullable(),
  sourcePage: z.number().int().positive(),
  sourceRow: z.string().trim().nullable(),
  sourceEvidence: z.string().trim().min(1),
  rawText: z.string().nullable(),
});

export const extractedRecordProposalSchema = z.discriminatedUnion('kind', [
  bracketProposalSchema,
  conceptProposalSchema,
]);

export type BracketProposal = z.infer<typeof bracketProposalSchema>;
export type ConceptProposal = z.infer<typeof conceptProposalSchema>;
export type ExtractedRecordProposal = z.infer<typeof extractedRecordProposalSchema>;

/** Table-level metadata proposed by an extractor run. */
export const tableMetadataSchema = z.object({
  tableType: z.enum(TABLE_TYPES),
  name: z.string().trim().nullable(),
  legalBasis: z.string().trim().nullable(),
  decreeResolucion: z.string().trim().nullable(),
  taxYear: z.number().int().min(1990).max(2100).nullable(),
  uvtValueCop: looseNumericText.nullable(),
  effectiveFrom: z.string().date().nullable(),
  effectiveTo: z.string().date().nullable(),
});

export type TableMetadata = z.infer<typeof tableMetadataSchema>;

/** Output of a full extraction step: metadata plus record proposals. */
export const extractionResultSchema = z.object({
  metadata: tableMetadataSchema,
  records: z.array(extractedRecordProposalSchema),
});

export type ExtractionResult = z.infer<typeof extractionResultSchema>;

/** Deterministic PDF profile produced by the profiling step. */
export const documentProfileSchema = z.object({
  documentId: z.uuid(),
  filename: z.string().min(1),
  sha256: z.string().length(64),
  pageCount: z.number().int().nonnegative(),
  fileSizeBytes: z.number().int().nonnegative(),
  hasTextLayer: z.boolean(),
  extractedTextChars: z.number().int().nonnegative(),
  textCharsPerPage: z.array(z.number().int().nonnegative()),
  printableTextRatio: z.number().min(0).max(1),
  tableCandidates: z.number().int().nonnegative(),
  nativeParseConfidence: z.number().min(0).max(1),
  requiresOcr: z.boolean(),
  errors: z.array(z.string()),
});

export type DocumentProfile = z.infer<typeof documentProfileSchema>;

/** Deterministic routing decision with explainable rationale. */
export const routeDecisionSchema = z.object({
  route: z.enum(EXTRACTION_ROUTES),
  confidence: z.number().min(0).max(1),
  thresholds: z.record(z.string(), z.number()),
  reasons: z.array(z.string()).min(1),
});

export type RouteDecision = z.infer<typeof routeDecisionSchema>;

/** Normalized bracket after deterministic number/percent conversion. */
export const normalizedBracketSchema = z.object({
  rangeOrder: z.number().int().nonnegative(),
  filingStatus: z.string().trim().nullable(),
  incomeLowerUvt: canonicalDecimal.nullable(),
  incomeUpperUvt: canonicalDecimal.nullable(),
  incomeLowerCop: canonicalDecimal.nullable(),
  incomeUpperCop: canonicalDecimal.nullable(),
  marginalRate: canonicalDecimal.nullable(),
  baseDeductionUvt: canonicalDecimal.nullable(),
  formulaText: z.string().trim().nullable(),
  sourcePage: z.number().int().positive(),
  sourceRow: z.string().trim().nullable(),
  sourceEvidence: z.string().trim().min(1),
  rawText: z.string().nullable(),
});
export type NormalizedBracket = z.infer<typeof normalizedBracketSchema>;

export const normalizedConceptSchema = z.object({
  conceptName: z.string().trim().min(1),
  conceptCode: z.string().trim().nullable(),
  filerType: z.enum(FILER_TYPES).nullable(),
  minBaseUvt: canonicalDecimal.nullable(),
  minBaseCop: canonicalDecimal.nullable(),
  rate: canonicalDecimal.nullable(),
  legalArticle: z.string().trim().nullable(),
  sourcePage: z.number().int().positive(),
  sourceRow: z.string().trim().nullable(),
  sourceEvidence: z.string().trim().min(1),
  rawText: z.string().nullable(),
});
export type NormalizedConcept = z.infer<typeof normalizedConceptSchema>;

/** A fully normalized table ready for validation. */
export const normalizedTableSchema = z.object({
  sourceKey: z.string().trim().min(1),
  metadata: z.object({
    tableType: z.enum(TABLE_TYPES),
    name: z.string().trim().nullable(),
    legalBasis: z.string().trim().nullable(),
    decreeResolucion: z.string().trim().nullable(),
    taxYear: z.number().int().min(1990).max(2100).nullable(),
    uvtValueCop: canonicalDecimal.nullable(),
    effectiveFrom: z.string().date().nullable(),
    effectiveTo: z.string().date().nullable(),
  }),
  brackets: z.array(normalizedBracketSchema),
  concepts: z.array(normalizedConceptSchema),
});
export type NormalizedTable = z.infer<typeof normalizedTableSchema>;
