import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import type { Pool } from 'pg';
import { resetTestDatabase } from '../helpers/reset-db.js';
import { closeAppDb, createAppDb } from '../../src/infrastructure/database/app-db.js';
import {
  ingestionRuns,
  sourceDocuments,
  taxBrackets,
  taxTables,
} from '../../src/infrastructure/database/schema/index.js';
import { replaceDocumentTables } from '../../src/infrastructure/database/repositories/tax-table.repository.js';
import type { NormalizedTable } from '../../src/domain/schemas/tax-record.schema.js';
import { mastra } from '../../src/mastra/index.js';
import {
  getExtractionAdapter,
  setExtractionAdapter,
} from '../../src/infrastructure/llm/extraction-adapter.js';
import type { ExtractionCallResult } from '../../src/infrastructure/llm/extraction-adapter.js';

const RUN_TIMEOUT = 60_000;

async function startIngestion(documentReference: string): Promise<{
  resultStatus: string;
  output: Record<string, unknown>;
}> {
  const workflow = mastra.getWorkflow('ingestTaxDocumentWorkflow');
  const run = await workflow.createRun();
  const result = await run.start({ inputData: { ingestionRunId: crypto.randomUUID(), documentReference } });
  return {
    resultStatus: result.status,
    output: (result as { result?: Record<string, unknown> }).result ?? {},
  };
}

function conceptResultFixture(): ExtractionCallResult {
  return {
    result: {
      metadata: {
        tableType: 'retencion_por_concepto',
        name: 'Tarifa de retención en la fuente',
        legalBasis: 'Artículo 388 Estatuto Tributario',
        decreeResolucion: null,
        taxYear: 2025,
        uvtValueCop: '46096',
        effectiveFrom: '2025-01-01',
        effectiveTo: null,
      },
      records: [
        {
          kind: 'withholding_concept',
          tableType: 'retencion_por_concepto',
          taxYear: 2025,
          conceptName: 'Honorarios y comisiones',
          conceptCode: null,
          filerType: 'declarante',
          minBaseUvt: '4 UVT',
          minBaseCop: null,
          rate: '10%',
          legalArticle: 'Artículo 388 E.T.',
          sourcePage: 1,
          sourceRow: '1',
          sourceEvidence: 'Honorarios y comisiones base 4 UVT tarifa 10%',
          rawText: 'Honorarios y comisiones | Base: 4 UVT | 10%',
        },
        {
          kind: 'withholding_concept',
          tableType: 'retencion_por_concepto',
          taxYear: 2025,
          conceptName: 'Honorarios y comisiones',
          conceptCode: null,
          filerType: 'no_declarante',
          minBaseUvt: '4 UVT',
          minBaseCop: null,
          rate: '15%',
          legalArticle: 'Artículo 388 E.T.',
          sourcePage: 1,
          sourceRow: '1b',
          sourceEvidence: 'Honorarios no declarantes base 4 UVT tarifa 15%',
          rawText: 'Honorarios | Base: 4 UVT | 15%',
        },
        {
          kind: 'withholding_concept',
          tableType: 'retencion_por_concepto',
          taxYear: 2025,
          conceptName: 'Servicios',
          conceptCode: null,
          filerType: 'declarante',
          minBaseUvt: '4 UVT',
          minBaseCop: null,
          rate: '6%',
          legalArticle: 'Artículo 388 E.T.',
          sourcePage: 1,
          sourceRow: '2',
          sourceEvidence: 'Servicios base 4 UVT tarifa 6%',
          rawText: 'Servicios | Base: 4 UVT | 6%',
        },
        {
          kind: 'withholding_concept',
          tableType: 'retencion_por_concepto',
          taxYear: 2025,
          conceptName: 'Compras',
          conceptCode: null,
          filerType: 'no_declarante',
          minBaseUvt: '27 UVT',
          minBaseCop: null,
          rate: '2,5%',
          legalArticle: 'Artículo 388 E.T.',
          sourcePage: 1,
          sourceRow: '3',
          sourceEvidence: 'Compras no declarantes base 27 UVT tarifa 2,5%',
          rawText: 'Compras | Base: 27 UVT | 2,5%',
        },
      ],
    },
    model: { modelName: 'mock-text-model', promptVersion: 'test-1' },
  };
}

function bracketVisionResult(): ExtractionCallResult {
  const rows = [0, 95, 150, 360, 640, 945, 2300];
  return {
    result: {
      metadata: {
        tableType: 'renta_personas_naturales',
        name: null,
        legalBasis: 'Artículo 383 Estatuto Tributario (scan)',
        decreeResolucion: 'Decreto 0163 de 2024',
        taxYear: 2025,
        uvtValueCop: '46096',
        effectiveFrom: '2025-01-01',
        effectiveTo: null,
      },
      records: rows.map((lower, index) => ({
        kind: 'bracket' as const,
        tableType: 'renta_personas_naturales' as const,
        taxYear: 2025,
        filingStatus: null,
        incomeLowerUvt: String(lower),
        incomeUpperUvt: index < rows.length - 1 ? String(rows[index + 1]!) : null,
        incomeLowerCop: null,
        incomeUpperCop: null,
        marginalRate: index === 0 ? '0%' : `${[19, 28, 33, 35, 37, 39][index - 1]!}%`,
        baseDeductionUvt: null,
        formulaText: null,
        sourcePage: 1,
        sourceRow: String(index),
        sourceEvidence: `row ${index} of scanned table`,
        rawText: `scanned row ${index}`,
      })),
    },
    model: { modelName: 'mock-vision-model', promptVersion: 'test-1' },
  };
}

describe.sequential('ingestion workflow persistence', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = await resetTestDatabase();
  });

  afterAll(async () => {
    await closeAppDb();
    await pool.end();
    setExtractionAdapter(null);
  });

  it.skipIf(!process.env.TEST_DATABASE_URL)(
    'ingests the native fixture end-to-end and stays idempotent on re-run',
    async () => {
      const first = await startIngestion('fixture://01-native-clean.pdf');
      expect(first.resultStatus).toBe('success');
      expect(first.output.status).toBe('succeeded');
      expect(first.output.selectedRoute).toBe('native');

      const db = createAppDb();
      const tables = await db.select().from(taxTables).where(eq(taxTables.isActive, 1));
      expect(tables).toHaveLength(1);
      expect(tables[0]!.tableType).toBe('retencion_salarios');
      expect(tables[0]!.uvtValueCop).toBe('46096.00');

      const brackets = await db
        .select()
        .from(taxBrackets)
        .where(eq(taxBrackets.taxTableId, tables[0]!.id));
      expect(brackets).toHaveLength(7);

      // Idempotency: re-ingesting must supersede, not duplicate.
      const second = await startIngestion('fixture://01-native-clean.pdf');
      expect(second.resultStatus).toBe('success');

      const activeTables = await db.select().from(taxTables).where(eq(taxTables.isActive, 1));
      expect(activeTables).toHaveLength(1);
      expect(activeTables[0]!.supersededBy).toBeNull();

      const allTables = await db.select().from(taxTables);
      expect(allTables.length).toBe(2);
      // Supersession linkage: the deactivated version points at its successor.
      const superseded = allTables.find(t => t.isActive === 0)!;
      expect(superseded.supersededBy).toBe(activeTables[0]!.id);
      expect(superseded.effectiveTo).not.toBeNull();

      const activeBrackets = await db
        .select()
        .from(taxBrackets)
        .where(eq(taxBrackets.taxTableId, activeTables[0]!.id));
      expect(activeBrackets).toHaveLength(7);
    },
    RUN_TIMEOUT,
  );

  it.skipIf(!process.env.TEST_DATABASE_URL)(
    'routes usable-but-messy text through text_llm with a mocked adapter',
    async () => {
      setExtractionAdapter({
        extractFromText: async () => conceptResultFixture(),
        extractFromImages: async () => {
          throw new Error('not expected on text_llm route');
        },
      });

      const run = await startIngestion('fixture://02-native-messy.pdf');
      expect(run.resultStatus).toBe('success');
      expect(run.output.selectedRoute).toBe('text_llm');
      expect(run.output.counts).toMatchObject({ accepted: 4 });

      const db = createAppDb();
      const tables = await db.select().from(taxTables).where(eq(taxTables.isActive, 1));
      const conceptTable = tables.find(t => t.tableType === 'retencion_por_concepto');
      expect(conceptTable).toBeDefined();
      expect(conceptTable!.legalBasis).toContain('388');
    },
    RUN_TIMEOUT,
  );

  it.skipIf(!process.env.TEST_DATABASE_URL)(
    'routes image-only documents through vision_llm with a mocked adapter',
    async () => {
      setExtractionAdapter({
        extractFromText: async () => {
          throw new Error('not expected on vision route');
        },
        extractFromImages: async () => bracketVisionResult(),
      });

      const run = await startIngestion('fixture://04-image-scan-clean.pdf');
      expect(run.resultStatus).toBe('success');
      expect(run.output.selectedRoute).toBe('vision_llm');
      expect(run.output.counts).toMatchObject({ records: 7 });
      expect(getExtractionAdapter).toBeDefined();

      const db = createAppDb();
      const tables = await db.select().from(taxTables).where(eq(taxTables.isActive, 1));
      expect(tables.map(t => t.tableType)).toContain('renta_personas_naturales');
    },
    RUN_TIMEOUT,
  );

  it.skipIf(!process.env.TEST_DATABASE_URL)(
    'batch workflow ingests items in parallel and isolates per-item failures',
    async () => {
      const db = createAppDb();
      const documents = [
        'fixture://01-native-clean.pdf',
        // The route pre-validates references, but the workflow itself must be
        // the isolation boundary: this item fails without cancelling the rest.
        'fixture://missing-fixture-does-not-exist.pdf',
      ];
      // Same transactional creation path the API route uses.
      const { createBatchRunWithItems } = await import(
        '../../src/infrastructure/database/repositories/ingestion-run.repository.js'
      );
      const batch = await createBatchRunWithItems(db, {
        documentReferences: documents,
        concurrency: 2,
      });

      const workflow = mastra.getWorkflow('batchIngestDocumentsWorkflow');
      const run = await workflow.createRun();
      const outcome = await run.start({
        inputData: {
          batchRunId: batch.parent.id,
          concurrency: 2,
          items: documents.map((documentReference, index) => ({
            ingestionRunId: batch.items[index]!.id,
            documentReference,
          })),
        },
      });
      expect(outcome.status).toBe('success');

      const results = (outcome as { result?: Array<Record<string, unknown>> }).result ?? [];
      expect(results).toHaveLength(2);
      // Order preserved; the healthy document still succeeded end-to-end.
      expect(results[0]).toMatchObject({ status: 'succeeded', selectedRoute: 'native' });
      expect((results[0]!.counts as { accepted: number }).accepted).toBeGreaterThan(0);
      expect(results[1]).toMatchObject({ status: 'failed' });
      expect(String(results[1]!.failureReason)).toContain('batch item failed');

      // Every child run row reached a terminal state - none stranded.
      const childRows = await db
        .select()
        .from(ingestionRuns)
        .where(eq(ingestionRuns.batchId, batch.parent.id));
      expect(childRows).toHaveLength(2);
      for (const row of childRows) {
        expect(['succeeded', 'failed', 'partial', 'manual_review']).toContain(row.status);
      }
      const failedRow = childRows.find(row => row.status === 'failed')!;
      expect(failedRow.failureReason).toContain('batch item failed');

      // Parent aggregate derived deterministically from the children.
      const [parent] = await db
        .select()
        .from(ingestionRuns)
        .where(eq(ingestionRuns.id, batch.parent.id));
      expect(parent!.status).toBe('partial');

      // The healthy document published exactly one active table (supersession intact).
      const activeTables = await db.select().from(taxTables).where(eq(taxTables.isActive, 1));
      expect(activeTables.filter(t => t.tableType === 'retencion_salarios')).toHaveLength(1);
    },
    RUN_TIMEOUT,
  );

  describe.skipIf(!process.env.TEST_DATABASE_URL)('replaceDocumentTables policy', () => {
    async function insertDocument(db: ReturnType<typeof createAppDb>): Promise<string> {
      const [doc] = await db
        .insert(sourceDocuments)
        .values({
          filename: `repo-test-${crypto.randomUUID()}.pdf`,
          sha256: crypto.randomUUID().replaceAll('-', ''),
          pageCount: 1,
          fileSizeBytes: 1024,
          storageReference: `fixture://repo-test.pdf#${crypto.randomUUID().slice(0, 12)}`,
          extractionRoute: 'native',
          extractionConfidence: null,
          profile: {},
        })
        .returning({ id: sourceDocuments.id });
      return doc!.id;
    }

    function tableForKey(sourceKey: string, taxYear: number): NormalizedTable {
      const upper = String(90 + taxYear);
      return {
        sourceKey,
        metadata: {
          tableType: 'retencion_salarios',
          name: null,
          legalBasis: 'Artículo 383 Estatuto Tributario',
          decreeResolucion: null,
          taxYear,
          uvtValueCop: '46096',
          effectiveFrom: `${taxYear}-01-01`,
          effectiveTo: null,
        },
        brackets: [
          {
            rangeOrder: 0,
            filingStatus: null,
            incomeLowerUvt: '0',
            incomeUpperUvt: upper,
            incomeLowerCop: '0',
            incomeUpperCop: String(Number(upper) * 46096),
            marginalRate: '0.19',
            baseDeductionUvt: null,
            formulaText: null,
            sourcePage: 1,
            sourceRow: '1',
            sourceEvidence: `row for ${taxYear}`,
            rawText: `0 - ${upper}`,
          },
        ],
        concepts: [],
      };
    }

    it('links superseded versions to their replacement', async () => {
      const db = createAppDb();
      const documentId = await insertDocument(db);
      await replaceDocumentTables(db, documentId, [tableForKey('retencion_salarios:2025', 2025)]);
      const replacementIds = await replaceDocumentTables(db, documentId, [
        tableForKey('retencion_salarios:2025', 2025),
      ]);

      const rows = await db.select().from(taxTables).where(eq(taxTables.documentId, documentId));
      const active = rows.filter(r => r.isActive === 1);
      const inactive = rows.filter(r => r.isActive === 0);
      expect(active.map(r => r.id)).toEqual(replacementIds);
      expect(inactive).toHaveLength(1);
      expect(inactive[0]!.supersededBy).toBe(replacementIds[0]);
      expect(inactive[0]!.effectiveTo).not.toBeNull();
    });

    it('deactivates orphaned active rows when the extracted tax year drifts', async () => {
      const db = createAppDb();
      const documentId = await insertDocument(db);
      await replaceDocumentTables(db, documentId, [tableForKey('retencion_salarios:2025', 2025)]);
      // A re-run whose extractor now labels the table with a different year
      // must not leave the 2025 version active forever.
      await replaceDocumentTables(db, documentId, [tableForKey('retencion_salarios:2026', 2026)]);

      const active = await db
        .select()
        .from(taxTables)
        .where(and(eq(taxTables.documentId, documentId), eq(taxTables.isActive, 1)));
      expect(active.map(r => r.sourceKey)).toEqual(['retencion_salarios:2026']);
    });

    it('serializes concurrent replacements of one document without unique-index failures', async () => {
      const db = createAppDb();
      const documentId = await insertDocument(db);

      const results = await Promise.all([
        replaceDocumentTables(db, documentId, [tableForKey('retencion_salarios:2025', 2025)]),
        replaceDocumentTables(db, documentId, [tableForKey('retencion_salarios:2025', 2025)]),
      ]);
      for (const ids of results) {
        expect(ids).toHaveLength(1);
      }

      const rows = await db.select().from(taxTables).where(eq(taxTables.documentId, documentId));
      expect(rows.filter(r => r.isActive === 1)).toHaveLength(1);
      // Both runs committed: exactly one supersession chain, no lost update.
      expect(rows).toHaveLength(2);
      const activeRow = rows.find(r => r.isActive === 1)!;
      const inactiveRow = rows.find(r => r.isActive === 0)!;
      expect(inactiveRow.supersededBy).toBe(activeRow.id);
    }, 30_000);
  });
});
