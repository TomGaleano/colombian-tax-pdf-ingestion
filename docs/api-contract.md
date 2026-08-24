# API contract

Base URL: deployment URL (see evaluator walkthrough). All bodies are JSON. Custom routes are validated with Zod; invalid input → `400` with `{ error, details[] }` (details entries are `{ path, message }`, identical shape for every validation layer).

## Authentication

| Endpoint | Auth |
|---|---|
| `GET /health` | public (Mastra platform built-in liveness: `{"success":true}`) |
| `GET /v1/health` | public (application readiness probe) |
| `GET /v1/tax-tables`, `GET /v1/tax-tables/:tableId`, `GET /v1/tax-tables/:tableId/brackets` | public |
| `GET /v1/withholding-concepts` | public |
| `POST /v1/ingestions` | `X-API-Key: <INGESTION_API_KEY>` |
| `GET /v1/ingestions/:ingestionId` | `X-API-Key: <INGESTION_API_KEY>` |
| Built-in Mastra endpoints (`/api/agents/*`, `/api/workflows/*`, …) | same SimpleAuth token via `X-API-Key` |

Errors from auth: `401 {"error":"Missing or invalid X-API-Key header"}`. The key is compared in constant time; the public dev fallback key is rejected at boot unless explicitly allowed for local development.

## Endpoints

### GET /health
Platform liveness, served by Mastra itself: `200 {"success":true}`. Custom routes cannot override this path.

### GET /v1/health
Application readiness with database connectivity: `200 {"status":"ok","database":"up","timestamp":"…"}` — `503 {"status":"degraded", …}` when the application database is unreachable. Use this endpoint to distinguish an API problem from a database problem.

### GET /v1/tax-tables
Query: `table_type?` (enum), `tax_year?` (int), `page?` (≥1, default 1), `page_size?` (1–100, default 50).
Stable sort: `tax_year DESC, table_type, id`. Returns active versions only.

```json
{
  "data": [
    { "id": "uuid", "documentId": "uuid", "tableType": "retencion_salarios",
      "legalBasis": "Artículo 383 Estatuto Tributario", "taxYear": 2025,
      "uvtValueCop": 46096, "effectiveFrom": "2025-01-01", "effectiveTo": null, "isActive": true }
  ],
  "pagination": { "page": 1, "pageSize": 50, "total": 3 }
}
```

Empty result for valid filters without matches: `{"data":[],"pagination":{…,"total":0}}`.
Invalid filter values → `400`.

### GET /v1/tax-tables/:tableId
`404` when unknown/inactive. Adds `sourceDocument` block (`filename`, `sha256`, `pageCount`, extraction route) and full ordered `brackets[]` each with:

```json
{ "rangeOrder": 2, "incomeLowerUvt": 150, "incomeUpperUvt": null,
  "marginalRate": 0.28, "baseDeductionUvt": 10.55,
  "formulaText": "(Ingresos lab-150 UVT)*28% + 10,55 UVT",
  "rawText": "150 en adelante UVT | 28%",
  "source": { "page": 1, "row": "3", "evidence": "De 150 UVT en adelante" } }
```

`incomeUpperUvt: null` = open-ended (`en adelante`). Rates are decimals.

### GET /v1/tax-tables/:tableId/brackets
Bracket rows only, ordered by `rangeOrder` (same row shape as above). Returns `{ "data": [...] }` — no pagination object: a table's bracket set is bounded and always returned in full.

### GET /v1/withholding-concepts
Query: `concept_name?` (case-insensitive substring), `filer_type?` (`declarante|no_declarante|ambos`), `tax_year?`, pagination.

```json
{ "id": "uuid", "taxTableId": "uuid", "conceptName": "Honorarios y comisiones",
  "filerType": "declarante", "minimumBaseUvt": 4, "rate": 0.1,
  "legalArticle": "Artículo 388 E.T.", "legalBasis": "…",
  "source": { "documentId": "uuid", "page": 1, "evidence": "verbatim row text" } }
```

### POST /v1/ingestions
Headers: `X-API-Key`, `Content-Type: application/json`, optional `Idempotency-Key`.
Body: `{ "documentReference": "fixture://<name>.pdf" }` — only bundled fixture names are accepted (regex-validated, no traversal).

Idempotency: sending `Idempotency-Key: <8-128 URL-safe chars>` binds the run to the key. A retried POST with the same key returns the original run (`202 {"ingestionId":"…","status":"…","reused":true}`) instead of duplicating expensive LLM work.

Admission control (429 responses):
- Per-key sliding window: max `INGESTION_RATE_LIMIT` (default 60) POSTs per minute.
- Queue-depth cap: max `INGESTION_CONCURRENCY` (default 2) pipelines queued/running at once.

Responses:
- `202 {"ingestionId":"uuid","status":"accepted"}` — pipeline runs in background.
- `202 {"ingestionId":"uuid","status":"…","reused":true}` — idempotent replay.
- `400` invalid body · `401` bad key · `429` rate limit or queue at capacity.

### GET /v1/ingestions/:ingestionId
Protected. Safe diagnostics only — never prompts or credentials.

```json
{ "id": "uuid", "status": "manual_review", "selectedRoute": "vision_llm",
  "routeConfidence": 0.85, "validationScore": null,
  "parserVersion": "1.1.0", "promptVersion": "1.0.0", "modelName": "deepseek-v4-flash-vision-exp",
  "counts": { "records": 0, "accepted": 0, "rejected": 0 },
  "failureReason": null,
  "reviewReasons": ["no text layer found (image-only document)"],
  "stepErrors": {},
  "trace": { "mastraRunId": "uuid" },
  "document": { "id": "uuid", "filename": "06-unusable.pdf", "sha256": "…", "pageCount": 1, "storageReference": "…" },
  "startedAt": "…", "completedAt": "…" }
```

Statuses: `queued → running → succeeded | partial | failed | manual_review`.
Unknown id → `404`.

## OpenAPI

Served at `/api/openapi.json`; Swagger UI at `/swagger-ui`. The committed contract lives at `docs/api/openapi.json`; CI checks drift via `pnpm openapi:export -- --check`.
