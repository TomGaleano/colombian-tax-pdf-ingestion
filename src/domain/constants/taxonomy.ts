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
export const PARSER_VERSION = '1.1.0';
/** Bumped whenever LLM prompts or structured-output schemas change. */
export const PROMPT_VERSION = '1.0.0';
/** Max parallel vision-model extraction calls (in-process concurrency cap). */
export const VISION_PAGE_CONCURRENCY = 2;
/** Default per LLM call timeout; hung providers may not block a run forever. */
export const LLM_TIMEOUT_MS = 90_000;
/** Max concurrent ingestion pipelines in this single-worker process. */
export const INGESTION_CONCURRENCY_LIMIT = 2;
/** Requests allowed per API key per rate window before 429 (POST /v1/ingestions). */
export const INGESTION_RATE_LIMIT_PER_MINUTE = 60;
/** Max documents accepted by a single batch request (POST /v1/ingestions/batch). */
export const MAX_BATCH_SIZE = 25;
/** Upper bound for a batch's parallel pipelines regardless of the global budget. */
export const MAX_BATCH_CONCURRENCY = 4;
/** Foreach concurrency used when the client does not ask for one explicitly. */
export const DEFAULT_BATCH_CONCURRENCY = 2;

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
