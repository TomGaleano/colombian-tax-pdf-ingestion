import { relations, sql } from 'drizzle-orm';
import {
  bigint,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgSchema,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';

/**
 * Application-owned schema. All tax-domain tables live here so that application
 * migrations can never touch Mastra-owned runtime tables (see ADR 0006).
 */
export const appSchema = pgSchema('app');

export { EXTRACTION_ROUTES, RUN_STATUSES, TABLE_TYPES, FILER_TYPES } from '../../../domain/constants/taxonomy';
export type {
  ExtractionRoute,
  RunStatus,
  TableType,
  FilerType,
} from '../../../domain/constants/taxonomy';

export const sourceDocuments = appSchema.table(
  'source_documents',
  {
    id: uuid().primaryKey().defaultRandom(),
    filename: text().notNull(),
    sha256: text().notNull(),
    pageCount: integer('page_count').notNull(),
    fileSizeBytes: bigint('file_size_bytes', { mode: 'number' }),
    storageReference: text('storage_reference').notNull(),
    extractionRoute: text('extraction_route').notNull(),
    extractionConfidence: numeric('extraction_confidence', { precision: 6, scale: 4 }),
    profile: jsonb('metadata'),
    ingestedAt: timestamp('ingested_at', { withTimezone: true }).notNull().defaultNow(),
  },
  table => [uniqueIndex('source_documents_sha256_key').on(table.sha256)],
);

export const ingestionRuns = appSchema.table(
  'ingestion_runs',
  {
    id: uuid().primaryKey().defaultRandom(),
    documentId: uuid('document_id').references(() => sourceDocuments.id),
    mastraRunId: text('mastra_trace_id'),
    /** Client-supplied idempotency key: a retry with the same key never duplicates a run. */
    idempotencyKey: text('idempotency_key'),
    /**
     * Row role in the batch model (ADR 0009): 'single' is a classic one-document
     * run, 'batch' is the parent aggregate created by POST /v1/ingestions/batch,
     * 'batch_item' is one per-document child of a batch parent.
     */
    runKind: text('run_kind').notNull().default('single'),
    /** Parent batch run for 'batch_item' rows; null for single/batch rows. */
    batchId: uuid('batch_id').references((): AnyPgColumn => ingestionRuns.id),
    /** Pipelines this batch may run in parallel; reserved at admission time. */
    batchConcurrency: integer('batch_concurrency'),
    status: text().notNull().default('queued'),
    selectedRoute: text('selected_route'),
    routeConfidence: numeric('route_confidence', { precision: 6, scale: 4 }),
    parserVersion: text('parser_version'),
    promptVersion: text('prompt_version'),
    modelName: text('model_name'),
    validationScore: numeric('validation_score', { precision: 6, scale: 4 }),
    recordCount: integer('record_count').notNull().default(0),
    acceptedCount: integer('accepted_count').notNull().default(0),
    rejectedCount: integer('rejected_count').notNull().default(0),
    failureReason: text('failure_reason'),
    reviewReasons: jsonb('review_reasons').$type<string[]>(),
    stepErrors: jsonb('step_errors').$type<Record<string, string>>(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  table => [
    index('ingestion_runs_document_idx').on(table.documentId),
    index('ingestion_runs_batch_idx').on(table.batchId),
    uniqueIndex('ingestion_runs_idempotency_key_unique').on(table.idempotencyKey),
    check(
      'ingestion_runs_status_check',
      sql`${table.status} in ('queued', 'running', 'succeeded', 'partial', 'failed', 'manual_review')`,
    ),
    check(
      'ingestion_runs_kind_check',
      sql`${table.runKind} in ('single', 'batch', 'batch_item')`,
    ),
  ],
);

export const taxTables = appSchema.table(
  'tax_tables',
  {
    id: uuid().primaryKey().defaultRandom(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => sourceDocuments.id, { onDelete: 'cascade' }),
    /** Deterministic identity within a document, e.g. "retencion_salarios:2025". */
    sourceKey: text('source_key').notNull(),
    tableType: text('table_type').notNull(),
    name: text(),
    legalBasis: text('legal_basis'),
    decreeResolucion: text('decree_resolucion'),
    taxYear: integer('tax_year'),
    uvtValueCop: numeric('uvt_value_cop', { precision: 14, scale: 2 }),
    effectiveFrom: date('effective_from'),
    effectiveTo: date('effective_to'),
    /** Only one active version of (document, sourceKey) may exist; history rows are inactive. */
    isActive: integer('is_active').notNull().default(1),
    supersededBy: uuid('superseded_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  table => [
    uniqueIndex('tax_tables_active_natural_key')
      .on(table.documentId, table.sourceKey)
      .where(sql`is_active = 1`),
    index('tax_tables_lookup_idx').on(table.tableType, table.taxYear),
    check(
      'tax_tables_type_check',
      sql`${table.tableType} in ('renta_personas_naturales', 'retencion_salarios', 'retencion_por_concepto', 'ganancias_ocasionales', 'otro')`,
    ),
  ],
);

export const taxBrackets = appSchema.table(
  'tax_brackets',
  {
    id: uuid().primaryKey().defaultRandom(),
    taxTableId: uuid('tax_table_id')
      .notNull()
      .references(() => taxTables.id, { onDelete: 'cascade' }),
    rangeOrder: integer('range_order').notNull(),
    filingStatus: text('filing_status'),
    incomeLowerUvt: numeric('income_lower_uvt', { precision: 14, scale: 2 }),
    incomeUpperUvt: numeric('income_upper_uvt', { precision: 14, scale: 2 }),
    incomeLowerCop: numeric('income_lower_cop', { precision: 16, scale: 2 }),
    incomeUpperCop: numeric('income_upper_cop', { precision: 16, scale: 2 }),
    marginalRate: numeric('marginal_rate', { precision: 8, scale: 6 }),
    baseDeductionUvt: numeric('base_deduction_uvt', { precision: 14, scale: 2 }),
    formulaText: text('formula_text'),
    sourcePage: integer('source_page').notNull(),
    sourceRow: text('source_row'),
    sourceEvidence: text('source_evidence').notNull(),
    rawText: text('raw_text'),
  },
  table => [
    uniqueIndex('tax_brackets_natural_key').on(table.taxTableId, table.rangeOrder),
    index('tax_brackets_table_idx').on(table.taxTableId),
    check(
      'tax_brackets_bounds_non_negative',
      sql`(${table.incomeLowerUvt} is null or ${table.incomeLowerUvt} >= 0) and (${table.incomeUpperUvt} is null or ${table.incomeUpperUvt} >= 0)`,
    ),
    check(
      'tax_brackets_cop_bounds_non_negative',
      sql`(${table.incomeLowerCop} is null or ${table.incomeLowerCop} >= 0) and (${table.incomeUpperCop} is null or ${table.incomeUpperCop} >= 0)`,
    ),
    check(
      'tax_brackets_rate_range',
      sql`${table.marginalRate} is null or (${table.marginalRate} >= 0 and ${table.marginalRate} <= 1)`,
    ),
  ],
);

export const withholdingConcepts = appSchema.table(
  'withholding_concepts',
  {
    id: uuid().primaryKey().defaultRandom(),
    taxTableId: uuid('tax_table_id')
      .notNull()
      .references(() => taxTables.id, { onDelete: 'cascade' }),
    conceptName: text('concept_name').notNull(),
    conceptCode: text('concept_code'),
    filerType: text('filer_type').notNull(),
    minBaseUvt: numeric('min_base_uvt', { precision: 14, scale: 2 }),
    minBaseCop: numeric('min_base_cop', { precision: 16, scale: 2 }),
    rate: numeric('rate', { precision: 8, scale: 6 }),
    legalArticle: text('legal_article'),
    sourcePage: integer('source_page').notNull(),
    sourceRow: text('source_row'),
    sourceEvidence: text('source_evidence').notNull(),
    rawText: text('raw_text'),
  },
  table => [
    uniqueIndex('withholding_concepts_natural_key').on(
      table.taxTableId,
      table.conceptName,
      table.filerType,
    ),
    index('withholding_concepts_lookup_idx').on(table.conceptName, table.filerType),
    check(
      'withholding_concepts_filer_check',
      sql`${table.filerType} in ('declarante', 'no_declarante', 'ambos')`,
    ),
    check(
      'withholding_concepts_rate_range',
      sql`${table.rate} is null or (${table.rate} >= 0 and ${table.rate} <= 1)`,
    ),
  ],
);

export const sourceDocumentsRelations = relations(sourceDocuments, ({ many }) => ({
  runs: many(ingestionRuns),
  tables: many(taxTables),
}));

export const taxTablesRelations = relations(taxTables, ({ one, many }) => ({
  document: one(sourceDocuments, {
    fields: [taxTables.documentId],
    references: [sourceDocuments.id],
  }),
  brackets: many(taxBrackets),
  concepts: many(withholdingConcepts),
}));

export type SourceDocumentRow = typeof sourceDocuments.$inferSelect;
export type IngestionRunRow = typeof ingestionRuns.$inferSelect;
export type TaxTableRow = typeof taxTables.$inferSelect;
export type TaxBracketRow = typeof taxBrackets.$inferSelect;
export type WithholdingConceptRow = typeof withholdingConcepts.$inferSelect;
