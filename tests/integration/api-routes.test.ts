import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inArray } from 'drizzle-orm';
import { resetTestDatabase } from '../helpers/reset-db.js';
import { closeAppDb, createAppDb } from '../../src/infrastructure/database/app-db.js';
import { ingestionRuns } from '../../src/infrastructure/database/schema/index.js';
import { mastra } from '../../src/mastra/index.js';
import {
  listTaxTablesRoute,
  getTaxTableRoute,
  listTaxTableBracketsRoute,
} from '../../src/mastra/routes/tax-tables.route.js';
import { listWithholdingConceptsRoute } from '../../src/mastra/routes/withholding-concepts.route.js';
import { createIngestionRoute, getIngestionRoute } from '../../src/mastra/routes/ingestion.route.js';
import {
  createBatchIngestionRoute,
  getBatchIngestionRoute,
} from '../../src/mastra/routes/ingestion-batch.route.js';
import { ApiValidationError } from '../../src/mastra/middleware/error-handler.middleware.js';
import { MAX_BATCH_SIZE } from '../../src/domain/constants/taxonomy.js';

/**
 * Invokes a registered route handler through the same error boundary the
 * server applies globally, so tests assert real response codes.
 */
function handlerOf(route: unknown): (c: unknown) => Promise<Response> {
  return (route as { handler: (c: unknown) => Promise<Response> }).handler;
}

async function invoke(route: unknown, c: unknown): Promise<Response> {
  try {
    return await handlerOf(route)(c);
  } catch (error) {
    if (error instanceof ApiValidationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
}


interface StubRequest {
  header(name: string): string | undefined;
  query(): Record<string, string>;
  json(): Promise<unknown>;
}

function stubContext(options: {
  method?: string;
  params?: Record<string, string>;
  query?: Record<string, string>;
  body?: unknown;
  headers?: Record<string, string>;
}) {
  const request: StubRequest = {
    header: name => options.headers?.[name.toLowerCase()],
    query: () => options.query ?? {},
    json: async () => options.body,
  };
  const responses: Array<{ body: unknown; status?: number }> = [];
  const c = {
    req: {
      path: '/',
      method: options.method ?? 'GET',
      param: (key?: string) =>
        key === undefined ? (options.params ?? {}) : options.params?.[key],
      header: request.header,
      query: request.query,
      json: request.json,
    },
    get: (key: string) => (key === 'mastra' ? mastra : undefined),
    set: () => {},
    header: () => {},
    json: (body: unknown, status?: number) => {
      responses.push({ body, status });
      return new Response(JSON.stringify(body), {
        status: status ?? 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  };
  return { c, responses };
}

async function ingestAndWait(documentReference: string): Promise<{ ingestionId: string; finalStatus: string }> {
  const { c, responses } = stubContext({
    method: 'POST',
    body: { documentReference },
    headers: { 'x-api-key': process.env.INGESTION_API_KEY! },
  });
  // Fire-and-forget start inside handler; await workflow completion by polling.
  const response = await invoke(createIngestionRoute, c);
  expect(response.status).toBe(202);
  const created = responses[0]!.body as { ingestionId: string };

  const deadline = Date.now() + 30_000;
  let finalStatus = '';
  while (Date.now() < deadline) {
    const status = await fetchIngestion(created.ingestionId);
    if (!['queued', 'running'].includes(status.status)) {
      finalStatus = status.status;
      break;
    }
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  return { ingestionId: created.ingestionId, finalStatus };
}

async function fetchIngestion(id: string): Promise<{
  status: string;
  counts: { records: number; accepted: number };
  selectedRoute: string | null;
  document: { id: string; filename: string; sha256: string; pageCount: number } | null;
}> {
  const { c, responses } = stubContext({
    params: { ingestionId: id },
    headers: { 'x-api-key': process.env.INGESTION_API_KEY! },
  });
  await invoke(getIngestionRoute, c);
  return responses[0]!.body as never;
}

describe.sequential('custom API routes', () => {
  beforeAll(async () => {
    await resetTestDatabase();
    // Seed through the full pipeline so GETs serve genuinely persisted data.
    await ingestAndWait('fixture://01-native-clean.pdf');
  });

  afterAll(async () => {
    await closeAppDb();
  });

  it('GET /v1/health is public and reports database connectivity', async () => {
    const healthModule = await import('../../src/mastra/routes/health.route.js');
    const { c, responses } = stubContext({});
    const response = await invoke(healthModule.healthRoute, c);
    expect(response.status).toBe(200);
    expect(responses[0]!.body).toMatchObject({ status: 'ok', database: 'up' });
  });

  it('GET /v1/tax-tables returns paginated active tables with stable sorting', async () => {
    const { c, responses } = stubContext({ query: { page_size: '10' } });
    await invoke(listTaxTablesRoute, c);
    const body = responses[0]!.body as { data: unknown[]; pagination: { page: number; pageSize: number; total: number } };
    expect(body.data.length).toBeGreaterThan(0);
    expect(body.pagination).toMatchObject({ page: 1, pageSize: 10 });
  });

  it('GET /v1/tax-tables filters by table_type and tax_year', async () => {
    const { c, responses } = stubContext({
      query: { table_type: 'retencion_salarios', tax_year: '2025' },
    });
    await invoke(listTaxTablesRoute, c);
    const body = responses[0]!.body as { data: Array<{ tableType: string; taxYear: number }> };
    expect(body.data.length).toBeGreaterThan(0);
    for (const table of body.data) {
      expect(table.tableType).toBe('retencion_salarios');
      expect(table.taxYear).toBe(2025);
    }
  });

  it('GET /v1/tax-tables rejects invalid filter values with 400', async () => {
    const { c, responses } = stubContext({ query: { table_type: 'not_a_table' } });
    const response = await invoke(listTaxTablesRoute, c);
    expect(response.status).toBe(400);
    void responses;
  });

  it('GET /v1/tax-tables/:id includes provenance and ordered brackets', async () => {
    const listContext = stubContext({ query: {} });
    await invoke(listTaxTablesRoute, listContext.c);
    const listed = listContext.responses[0]!.body as { data: Array<{ id: string }> };
    const id = listed.data[0]!.id;

    const { c, responses } = stubContext({ params: { tableId: id } });
    await invoke(getTaxTableRoute, c);
    const detail = responses[0]!.body as {
      brackets: Array<{ rangeOrder: number; source: { page: number; evidence: string } }>;
      sourceDocument: { sha256: string } | null;
    };
    expect(detail.brackets.length).toBeGreaterThan(0);
    const orders = detail.brackets.map(b => b.rangeOrder);
    expect([...orders].sort((a, b) => a - b)).toEqual(orders);
    for (const bracket of detail.brackets) {
      expect(bracket.source.evidence.length).toBeGreaterThan(0);
      expect(bracket.source.page).toBeGreaterThan(0);
    }
    expect(detail.sourceDocument?.sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it('GET /v1/tax-tables/:id returns 404 for unknown ids', async () => {
    const { c } = stubContext({ params: { tableId: crypto.randomUUID() } });
    const response = await invoke(getTaxTableRoute, c);
    expect(response.status).toBe(404);
  });

  it('GET /v1/tax-tables/:tableId/brackets returns evidence rows', async () => {
    const listContext = stubContext({ query: {} });
    await invoke(listTaxTablesRoute, listContext.c);
    const listed = listContext.responses[0]!.body as { data: Array<{ id: string }> };

    const { c, responses } = stubContext({ params: { tableId: listed.data[0]!.id } });
    await invoke(listTaxTableBracketsRoute, c);
    const body = responses[0]!.body as { data: Array<{ rawText: string | null }> };
    expect(body.data.length).toBeGreaterThan(0);
  });

  it('GET /v1/withholding-concepts supports name/filer/year filters', async () => {
    const { c, responses } = stubContext({
      query: { concept_name: 'honorarios', filer_type: 'declarante', tax_year: '2026' },
    });
    await invoke(listWithholdingConceptsRoute, c);
    const body = responses[0]!.body as { data: unknown[] };
    expect(body.data).toEqual([]);
  });

  it('POST /v1/ingestions requires a valid X-API-Key', async () => {
    const bad = stubContext({ method: 'POST', body: { documentReference: 'fixture://01-native-clean.pdf' }, headers: {} });
    const response = await invoke(createIngestionRoute, bad.c);
    expect(response.status).toBe(401);

    const good = stubContext({
      method: 'POST',
      body: { documentReference: 'fixture://01-native-clean.pdf' },
      headers: { 'x-api-key': process.env.INGESTION_API_KEY! },
    });
    const okResponse = await invoke(createIngestionRoute, good.c);
    expect(okResponse.status).toBe(202);
    const body = good.responses[0]!.body as { ingestionId: string; status: string };
    expect(body.status).toBe('accepted');
    expect(body.ingestionId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('POST /v1/ingestions rejects malformed references with 400', async () => {
    const { c } = stubContext({
      method: 'POST',
      body: { documentReference: 'https://evil.example.com/payload.pdf' },
      headers: { 'x-api-key': process.env.INGESTION_API_KEY! },
    });
    const response = await invoke(createIngestionRoute, c);
    expect(response.status).toBe(400);
  });

  it('quarantined documents land in manual_review without publishing rows', async () => {
    // Deterministic quarantine: the vision adapter rejects (as when no
    // provider key is configured), so the run must end in manual_review with
    // zero published rows regardless of environment.
    const { setExtractionAdapter } = await import('../../src/infrastructure/llm/extraction-adapter.js');
    setExtractionAdapter({
      extractFromText: async () => {
        throw new Error('not expected on vision route');
      },
      extractFromImages: async () => {
        throw new Error('OPENCODE_API_KEY is not configured; LLM extraction routes are unavailable');
      },
    });

    const { finalStatus, ingestionId } = await ingestAndWait('fixture://06-unusable.pdf');
    setExtractionAdapter(null);
    expect(finalStatus).toBe('manual_review');

    const status = await fetchIngestion(ingestionId);
    expect(status.counts.accepted).toBe(0);
    expect(status.selectedRoute).toBe('vision_llm');
  }, 45_000);

  it('GET /v1/ingestions/:id links the ingested document (document_id populated)', async () => {
    const { ingestionId } = await ingestAndWait('fixture://01-native-clean.pdf');
    const status = await fetchIngestion(ingestionId);
    // Regression: ingestion_runs.document_id used to stay null forever.
    expect(status.document).not.toBeNull();
    expect(status.document!.filename).toBe('01-native-clean.pdf');
    expect(status.document!.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(status.document!.pageCount).toBeGreaterThan(0);
  }, 45_000);

  it('POST /v1/ingestions honors the Idempotency-Key header on retries', async () => {
    const key = `idem-${crypto.randomUUID()}`;
    const headers = {
      'x-api-key': process.env.INGESTION_API_KEY!,
      'idempotency-key': key,
    };

    const first = stubContext({
      method: 'POST',
      body: { documentReference: 'fixture://01-native-clean.pdf' },
      headers,
    });
    const firstResponse = await invoke(createIngestionRoute, first.c);
    expect(firstResponse.status).toBe(202);
    const created = first.responses[0]!.body as { ingestionId: string; reused?: boolean };
    expect(created.reused).toBeFalsy();

    // Network-style retry with the same key returns the original run.
    const retry = stubContext({
      method: 'POST',
      body: { documentReference: 'fixture://01-native-clean.pdf' },
      headers,
    });
    const retryResponse = await invoke(createIngestionRoute, retry.c);
    expect(retryResponse.status).toBe(202);
    const replayed = retry.responses[0]!.body as { ingestionId: string; reused: boolean };
    expect(replayed.reused).toBe(true);
    expect(replayed.ingestionId).toBe(created.ingestionId);

    // A different key starts a different run.
    const otherKey = stubContext({
      method: 'POST',
      body: { documentReference: 'fixture://01-native-clean.pdf' },
      headers: {
        'x-api-key': process.env.INGESTION_API_KEY!,
        'idempotency-key': `idem-${crypto.randomUUID()}`,
      },
    });
    const otherResponse = await invoke(createIngestionRoute, otherKey.c);
    expect(otherResponse.status).toBe(202);
    const other = otherKey.responses[0]!.body as { ingestionId: string };
    expect(other.ingestionId).not.toBe(created.ingestionId);
  });

  it('POST /v1/ingestions returns 429 when the durable queue is at capacity', async () => {
    const db = createAppDb();
    const filler = await db
      .insert(ingestionRuns)
      .values([{ status: 'running' }, { status: 'queued' }])
      .returning({ id: ingestionRuns.id });
    try {
      const { c } = stubContext({
        method: 'POST',
        body: { documentReference: 'fixture://01-native-clean.pdf' },
        headers: { 'x-api-key': process.env.INGESTION_API_KEY! },
      });
      const response = await invoke(createIngestionRoute, c);
      expect(response.status).toBe(429);
    } finally {
      await db
        .delete(ingestionRuns)
        .where(inArray(ingestionRuns.id, filler.map(f => f.id)));
    }
  });

  it('POST /v1/ingestions rejects malformed Idempotency-Key headers with 400', async () => {
    const { c } = stubContext({
      method: 'POST',
      body: { documentReference: 'fixture://01-native-clean.pdf' },
      headers: {
        'x-api-key': process.env.INGESTION_API_KEY!,
        'idempotency-key': 'bad key with spaces!',
      },
    });
    const response = await invoke(createIngestionRoute, c);
    expect(response.status).toBe(400);
  });

  describe('batch ingestion (POST /v1/ingestions/batch)', () => {
    interface BatchResponse {
      batchId: string;
      status: string;
      concurrency?: number;
      reused?: boolean;
      items?: Array<{ ingestionId: string; documentReference: string }>;
    }

    async function postBatch(
      body: unknown,
      headers: Record<string, string> = { 'x-api-key': process.env.INGESTION_API_KEY! },
    ): Promise<{ response: Response; body?: BatchResponse }> {
      const context = stubContext({ method: 'POST', body, headers });
      const response = await invoke(createBatchIngestionRoute, context.c);
      if (response.status !== 202) return { response };
      return { response, body: context.responses[0]!.body as BatchResponse };
    }

    async function fetchBatch(batchId: string): Promise<{
      status: string;
      concurrency: number | null;
      counts: {
        documents: number;
        byStatus: Record<string, number>;
        records: number;
        accepted: number;
      };
      items: Array<{
        ingestionId: string;
        status: string;
        selectedRoute: string | null;
        counts: { records: number; accepted: number; rejected: number };
        failureReason: string | null;
        documentId: string | null;
      }>;
    }> {
      const { c, responses } = stubContext({
        params: { batchId },
        headers: { 'x-api-key': process.env.INGESTION_API_KEY! },
      });
      await invoke(getBatchIngestionRoute, c);
      return responses[0]!.body as never;
    }

    async function waitUntilTerminal(batchId: string): Promise<Awaited<ReturnType<typeof fetchBatch>>> {
      const deadline = Date.now() + 30_000;
      let snapshot = await fetchBatch(batchId);
      while (['queued', 'running'].includes(snapshot.status) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 300));
        snapshot = await fetchBatch(batchId);
      }
      return snapshot;
    }

    /**
     * Earlier tests in this file start fire-and-forget single ingestions; the
     * durable queue-depth cap counts their rows. Batch admission tests need a
     * quiet queue, so wait until every reserved slot drains.
     */
    async function drainActiveRuns(): Promise<void> {
      const { countReservedPipelineSlots } = await import(
        '../../src/infrastructure/database/repositories/ingestion-run.repository.js'
      );
      const db = createAppDb();
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        const { standalone, batchSlots } = await countReservedPipelineSlots(db);
        if (standalone + batchSlots === 0) return;
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      throw new Error('active ingestion runs did not drain within 20s');
    }

    it('requires a valid X-API-Key', async () => {
      const { response } = await postBatch({ documents: ['fixture://01-native-clean.pdf'] }, {});
      expect(response.status).toBe(401);
    });

    it('rejects empty and oversized document lists with 400', async () => {
      const empty = await postBatch({ documents: [] });
      expect(empty.response.status).toBe(400);

      const oversized = await postBatch({
        documents: Array.from({ length: MAX_BATCH_SIZE + 1 }, (_, i) => `fixture://pad-${i}.pdf`),
      });
      expect(oversized.response.status).toBe(400);
    });

    it('rejects references that do not resolve to bundled fixtures with 400', async () => {
      // Regex-valid but absent on disk: must fail at submission, not mid-batch.
      const { response } = await postBatch({
        documents: ['fixture://01-native-clean.pdf', 'fixture://does-not-exist.pdf'],
      });
      expect(response.status).toBe(400);
    });

    it('returns 429 when the batch reservation would exceed the pipeline budget', async () => {
      const db = createAppDb();
      const filler = await db
        .insert(ingestionRuns)
        .values([
          { status: 'running' },
          { status: 'queued' },
        ])
        .returning({ id: ingestionRuns.id });
      try {
        const { response } = await postBatch({ documents: ['fixture://01-native-clean.pdf'] });
        expect(response.status).toBe(429);
      } finally {
        await db
          .delete(ingestionRuns)
          .where(inArray(ingestionRuns.id, filler.map(f => f.id)));
      }
    });

    it('honors the Idempotency-Key header across retries', async () => {
      await drainActiveRuns();
      const key = `idem-batch-${crypto.randomUUID()}`;
      const headers = {
        'x-api-key': process.env.INGESTION_API_KEY!,
        'idempotency-key': key,
      };

      const first = await postBatch({ documents: ['fixture://01-native-clean.pdf'] }, headers);
      expect(first.response.status).toBe(202);
      expect(first.body!.reused).toBeFalsy();

      const retry = await postBatch({ documents: ['fixture://01-native-clean.pdf'] }, headers);
      expect(retry.response.status).toBe(202);
      expect(retry.body!.reused).toBe(true);
      expect(retry.body!.batchId).toBe(first.body!.batchId);
    });

    it('ingests every document in parallel and aggregates child results', async () => {
      await drainActiveRuns();
      // Deterministic regardless of provider keys: vision extraction is forced
      // to reject so the image-only fixture quarantines without model calls.
      const { setExtractionAdapter } = await import('../../src/infrastructure/llm/extraction-adapter.js');
      setExtractionAdapter({
        extractFromText: async () => {
          throw new Error('not expected on these routes');
        },
        extractFromImages: async () => {
          throw new Error('OPENCODE_API_KEY is not configured; LLM extraction routes are unavailable');
        },
      });

      try {
        const accepted = await postBatch({
          documents: ['fixture://01-native-clean.pdf', 'fixture://06-unusable.pdf'],
        });
        expect(accepted.response.status).toBe(202);
        expect(accepted.body!.concurrency).toBeGreaterThan(0);
        expect(accepted.body!.items).toHaveLength(2);
        expect(accepted.body!.items![0]!.documentReference).toBe('fixture://01-native-clean.pdf');

        const final = await waitUntilTerminal(accepted.body!.batchId);
        expect(final.status).toBe('manual_review');
        expect(final.counts.documents).toBe(2);
        expect(final.counts.byStatus).toEqual({ succeeded: 1, manual_review: 1 });
        expect(final.items[0]!.status).toBe('succeeded');
        expect(final.items[0]!.selectedRoute).toBe('native');
        expect(final.items[0]!.counts.accepted).toBeGreaterThan(0);
        expect(final.items[0]!.documentId).not.toBeNull();
        expect(final.items[1]!.status).toBe('manual_review');
        expect(final.items[1]!.counts.accepted).toBe(0);
      } finally {
        setExtractionAdapter(null);
      }
    }, 45_000);
  });
});
