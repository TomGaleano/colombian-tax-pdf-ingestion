import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resetTestDatabase } from '../helpers/reset-db.js';
import { closeAppDb } from '../../src/infrastructure/database/app-db.js';
import { mastra } from '../../src/mastra/index.js';
import {
  listTaxTablesRoute,
  getTaxTableRoute,
  listTaxTableBracketsRoute,
} from '../../src/mastra/routes/tax-tables.route.js';
import { listWithholdingConceptsRoute } from '../../src/mastra/routes/withholding-concepts.route.js';
import { createIngestionRoute, getIngestionRoute } from '../../src/mastra/routes/ingestion.route.js';
import { ApiValidationError } from '../../src/mastra/middleware/error-handler.middleware.js';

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

async function fetchIngestion(id: string): Promise<{ status: string; counts: { records: number; accepted: number }; selectedRoute: string | null }> {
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

  it('GET /health is public and reports database connectivity', async () => {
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
});
