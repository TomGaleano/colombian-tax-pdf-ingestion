export const EXTRACTION_ROUTES = ['native', 'text_llm', 'vision_llm', 'manual_review'] as const;
export const RUN_STATUSES = [
  'queued',
  'running',
  'succeeded',
  'partial',
  'failed',
  'manual_review',
] as const;
export const TABLE_TYPES = [
  'renta_personas_naturales',
  'retencion_salarios',
  'retencion_por_concepto',
  'ganancias_ocasionales',
  'otro',
] as const;
export const FILER_TYPES = ['declarante', 'no_declarante', 'ambos'] as const;

export type ExtractionRoute = (typeof EXTRACTION_ROUTES)[number];
export type RunStatus = (typeof RUN_STATUSES)[number];
export type TableType = (typeof TABLE_TYPES)[number];
export type FilerType = (typeof FILER_TYPES)[number];

/** Bumped whenever deterministic parsing/normalization logic changes. */
export const PARSER_VERSION = '1.0.0';
/** Bumped whenever LLM prompts or structured-output schemas change. */
export const PROMPT_VERSION = '1.0.0';

/**
 * Deterministic routing thresholds. Stored alongside every classification so
 * decisions are explainable after the fact.
 */
export const ROUTE_THRESHOLDS = {
  /** Minimum average printable text characters per page to trust the text layer. */
  minTextCharsPerPage: 200,
  /** Minimum ratio of printable characters within extracted text. */
  minPrintableTextRatio: 0.6,
  /** Minimum native table-parse confidence for the pure-native route. */
  minNativeParseConfidence: 0.7,
  /** Below this validation score a document goes to manual review. */
  minValidationScore: 0.7,
} as const;
