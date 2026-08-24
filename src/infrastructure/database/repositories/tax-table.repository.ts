import { and, asc, count, desc, eq, ilike, inArray, sql } from 'drizzle-orm';
import type { AppDatabase } from '../app-db.js';
import {
  sourceDocuments,
  taxBrackets,
  taxTables,
  withholdingConcepts,
} from '../schema/index.js';
import type { NormalizedTable } from '../../../domain/schemas/tax-record.schema.js';

/**
 * Number of attempts for the whole replace transaction when concurrent
 * ingestion runs collide on the partial unique index (document_id, source_key).
 */
const SUPERSEDE_RETRIES = 3;

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === '23505'
  );
}

/**
 * Idempotent persistence of validated tables for a document.
 *
 * Policy: the previous active version of each (document, sourceKey) is marked
 * inactive and superseded by the freshly inserted version inside one
 * transaction, so reprocessing never duplicates active rows and readers only
 * ever see complete active versions. Any active row whose sourceKey the run no
 * longer produces (e.g. the extractor labels a table with a different tax
 * year) is also deactivated so stale active rows are never orphaned.
 *
 * Concurrency: the transaction locks all active rows of the document with
 * FOR UPDATE (serializing concurrent ingests of the same document) and retries
 * once on any residual partial-unique-index violation.
 */
export async function replaceDocumentTables(
  db: AppDatabase,
  documentId: string,
  tables: NormalizedTable[],
): Promise<string[]> {
  for (let attempt = 0; attempt < SUPERSEDE_RETRIES; attempt++) {
    try {
      return await db.transaction(async tx => {
        const insertedIds: string[] = [];

        // Serialize concurrent ingests of the same document: lock all active
        // table rows so another transaction cannot interleave its
        // supersede-then-insert between ours.
        await tx.execute(
          sql`select ${taxTables.id} from ${taxTables} where ${taxTables.documentId} = ${documentId} and ${taxTables.isActive} = 1 for update`,
        );

        // Snapshot the active rows and wholesale-supersede BEFORE inserting so
        // the partial unique index slot for each natural key frees up.
        const activeRows = await tx
          .select({ id: taxTables.id, sourceKey: taxTables.sourceKey })
          .from(taxTables)
          .where(and(eq(taxTables.documentId, documentId), eq(taxTables.isActive, 1)));
        const producedKeys = new Set(tables.map(t => t.sourceKey));
        const supersededIds = activeRows.filter(r => producedKeys.has(r.sourceKey)).map(r => r.id);
        const orphanedIds = activeRows.filter(r => !producedKeys.has(r.sourceKey)).map(r => r.id);

        if (supersededIds.length > 0) {
          await tx
            .update(taxTables)
            .set({
              isActive: 0,
              effectiveTo: sql`coalesce(${taxTables.effectiveTo}, current_date)`,
            })
            .where(
              and(
                eq(taxTables.documentId, documentId),
                eq(taxTables.isActive, 1),
                inArray(taxTables.id, supersededIds),
              ),
            );
        }
        if (orphanedIds.length > 0) {
          await tx
            .update(taxTables)
            .set({
              isActive: 0,
              effectiveTo: sql`coalesce(${taxTables.effectiveTo}, current_date)`,
            })
            .where(
              and(
                eq(taxTables.documentId, documentId),
                eq(taxTables.isActive, 1),
                inArray(taxTables.id, orphanedIds),
              ),
            );
        }

        for (const table of tables) {
          const [inserted] = await tx
            .insert(taxTables)
            .values({
              documentId,
              sourceKey: table.sourceKey,
              tableType: table.metadata.tableType,
              name: table.metadata.name,
              legalBasis: table.metadata.legalBasis,
              decreeResolucion: table.metadata.decreeResolucion,
              taxYear: table.metadata.taxYear,
              uvtValueCop: table.metadata.uvtValueCop,
              effectiveFrom: table.metadata.effectiveFrom,
              effectiveTo: table.metadata.effectiveTo,
            })
            .returning({ id: taxTables.id });
          const newId = inserted!.id;
          insertedIds.push(newId);

          if (table.brackets.length > 0) {
            await tx.insert(taxBrackets).values(
              table.brackets.map(bracket => ({
                taxTableId: newId,
                rangeOrder: bracket.rangeOrder,
                filingStatus: bracket.filingStatus,
                incomeLowerUvt: bracket.incomeLowerUvt,
                incomeUpperUvt: bracket.incomeUpperUvt,
                incomeLowerCop: bracket.incomeLowerCop,
                incomeUpperCop: bracket.incomeUpperCop,
                marginalRate: bracket.marginalRate,
                baseDeductionUvt: bracket.baseDeductionUvt,
                formulaText: bracket.formulaText,
                sourcePage: bracket.sourcePage,
                sourceRow: bracket.sourceRow,
                sourceEvidence: bracket.sourceEvidence,
                rawText: bracket.rawText,
              })),
            );
          }

          if (table.concepts.length > 0) {
            await tx.insert(withholdingConcepts).values(
              table.concepts.map(concept => ({
                taxTableId: newId,
                conceptName: concept.conceptName,
                conceptCode: concept.conceptCode,
                filerType: concept.filerType ?? 'ambos',
                minBaseUvt: concept.minBaseUvt,
                minBaseCop: concept.minBaseCop,
                rate: concept.rate,
                legalArticle: concept.legalArticle,
                sourcePage: concept.sourcePage,
                sourceRow: concept.sourceRow,
                sourceEvidence: concept.sourceEvidence,
                rawText: concept.rawText,
              })),
            );
          }
        }

        // Link history: point superseded versions at their replacement.
        for (let i = 0; i < tables.length; i++) {
          const sourceKey = tables[i]!.sourceKey;
          const newId = insertedIds[i];
          const oldIds = activeRows.filter(r => r.sourceKey === sourceKey).map(r => r.id);
          if (!newId || oldIds.length === 0) continue;
          await tx.update(taxTables).set({ supersededBy: newId }).where(inArray(taxTables.id, oldIds));
        }

        return insertedIds;
      });
    } catch (error) {
      if (isUniqueViolation(error) && attempt < SUPERSEDE_RETRIES - 1) {
        continue;
      }
      throw error;
    }
  }
  // Unreachable: loop always returns or throws.
  throw new Error('replaceDocumentTables exhausted retries');
}

export interface ListTaxTablesFilters {
  tableType?: string;
  taxYear?: number;
}

export async function listActiveTaxTables(
  db: AppDatabase,
  filters: ListTaxTablesFilters,
  page: number,
  pageSize: number,
) {
  const conditions = [eq(taxTables.isActive, 1)];
  if (filters.tableType) conditions.push(eq(taxTables.tableType, filters.tableType));
  if (filters.taxYear !== undefined) conditions.push(eq(taxTables.taxYear, filters.taxYear));
  const where = and(...conditions);

  const rows = await db
    .select()
    .from(taxTables)
    .where(where)
    .orderBy(desc(taxTables.taxYear), asc(taxTables.tableType), asc(taxTables.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  const [countRow] = await db.select({ total: count() }).from(taxTables).where(where);
  return { rows, total: Number(countRow?.total ?? 0) };
}

export async function getActiveTaxTableById(db: AppDatabase, id: string) {
  const [row] = await db
    .select()
    .from(taxTables)
    .where(and(eq(taxTables.id, id), eq(taxTables.isActive, 1)));
  return row ?? null;
}

export async function listBracketsForTable(db: AppDatabase, tableId: string) {
  return db
    .select()
    .from(taxBrackets)
    .where(eq(taxBrackets.taxTableId, tableId))
    .orderBy(asc(taxBrackets.rangeOrder));
}

export interface ListConceptsFilters {
  conceptName?: string;
  filerType?: string;
  taxYear?: number;
}

export async function listActiveWithholdingConcepts(
  db: AppDatabase,
  filters: ListConceptsFilters,
  page: number,
  pageSize: number,
) {
  const conditions = [eq(taxTables.isActive, 1)];
  if (filters.conceptName) conditions.push(ilike(withholdingConcepts.conceptName, `%${filters.conceptName}%`));
  if (filters.filerType) conditions.push(eq(withholdingConcepts.filerType, filters.filerType));
  if (filters.taxYear !== undefined) conditions.push(eq(taxTables.taxYear, filters.taxYear));
  const where = and(...conditions);

  const rows = await db
    .select({ concept: withholdingConcepts, table: taxTables })
    .from(withholdingConcepts)
    .innerJoin(taxTables, eq(withholdingConcepts.taxTableId, taxTables.id))
    .where(where)
    .orderBy(asc(withholdingConcepts.conceptName), asc(withholdingConcepts.filerType))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  const [countRow] = await db
    .select({ total: count() })
    .from(withholdingConcepts)
    .innerJoin(taxTables, eq(withholdingConcepts.taxTableId, taxTables.id))
    .where(where);

  return { rows, total: Number(countRow?.total ?? 0) };
}

export async function getSourceDocumentById(db: AppDatabase, id: string) {
  const [row] = await db.select().from(sourceDocuments).where(eq(sourceDocuments.id, id));
  return row ?? null;
}
