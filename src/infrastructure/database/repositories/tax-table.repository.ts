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
 * Idempotent persistence of validated tables for a document.
 *
 * Policy: the previous active version of each (document, sourceKey) is marked
 * inactive and superseded by the freshly inserted version inside one
 * transaction, so reprocessing never duplicates active rows and readers only
 * ever see complete active versions.
 */
export async function replaceDocumentTables(
  db: AppDatabase,
  documentId: string,
  tables: NormalizedTable[],
): Promise<string[]> {
  return db.transaction(async tx => {
    const insertedIds: string[] = [];
    const supersededOldIds: Array<{ sourceKey: string; oldIds: string[] }> = [];

    // Supersede previous active versions BEFORE inserting so the partial
    // unique index slot for each natural key frees up.
    for (const table of tables) {
      const oldRows = await tx
        .select({ id: taxTables.id })
        .from(taxTables)
        .where(
          and(
            eq(taxTables.documentId, documentId),
            eq(taxTables.sourceKey, table.sourceKey),
            eq(taxTables.isActive, 1),
          ),
        );
      if (oldRows.length > 0) {
        await tx
          .update(taxTables)
          .set({
            isActive: 0,
            effectiveTo: sql`coalesce(${taxTables.effectiveTo}, current_date)`,
          })
          .where(
            and(
              eq(taxTables.documentId, documentId),
              eq(taxTables.sourceKey, table.sourceKey),
              eq(taxTables.isActive, 1),
            ),
          );
        supersededOldIds.push({ sourceKey: table.sourceKey, oldIds: oldRows.map(r => r.id) });
      }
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
      const oldIds = supersededOldIds.find(e => e.sourceKey === sourceKey)?.oldIds ?? [];
      if (!newId || oldIds.length === 0) continue;
      await tx.update(taxTables).set({ supersededBy: newId }).where(inArray(taxTables.id, oldIds));
    }

    return insertedIds;
  });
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
