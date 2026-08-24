# Colombian Tax PDF Ingestion Service

A TypeScript service that ingests Colombian tax-table PDFs, extracts normalized tax records with deterministic-first routing (native parsing → text LLM → vision model), stores validated results in PostgreSQL, and exposes a read API — orchestrated entirely by [Mastra](https://mastra.ai).

> Synthetic fixtures only. The checked-in PDFs are generated test artifacts whose content mirrors the *structure* of published DIAN tables (Artículos 383/388 E.T., UVT 2025 = COP 46.096). They are not official guidance.

## Deployed service

| What | URL |
|---|---|
| Service root | https://colombian-tax-pdf-ingestion.server.mastra.cloud |
| Studio (traces/workflow runs) | https://colombian-tax-pdf-ingestion.studio.mastra.cloud |
| OpenAPI document | `<base>/api/openapi.json` |
| Swagger UI | `<base>/swagger-ui` |

Public: `GET /health` (platform liveness), `GET /v1/health` (readiness + DB connectivity), all `GET /v1/tax-*` and `GET /v1/withholding-concepts`.
API-key protected (`X-API-Key`): `POST /v1/ingestions`, `GET /v1/ingestions/:id`, `POST /v1/ingestions/batch`, `GET /v1/ingestions/batches/:batchId`, and every built-in Mastra workflow endpoint. Ingestion POSTs support an optional `Idempotency-Key` header for safe network retries and are admission-controlled (per-key rate limit + pipeline-budget cap, `429` when exceeded).

## Architecture

```mermaid
flowchart LR
    E[Evaluator] -->|HTTPS GET| M[Mastra Platform Server]
    O[Operator] -->|POST /v1/ingestions or /batch + X-API-Key| M

    subgraph M[Single Mastra process]
      R[Custom Hono routes] --> W[ingest-tax-document workflow]
      B[POST /v1/ingestions/batch] --> BW[batch-ingest-documents workflow<br/>foreach item, concurrency-bounded]
      BW --> W
      W --> P[Profile PDF] --> C[Classify route]
      C --> N[native parser] & T[mimo-v2.5 text LLM] & V[deepseek vision]
      N & T & V --> Z[Normalize] --> Val[Validate gate] --> Pers[Persist idempotent] --> F[Finalize]
    end

    M --> ADB[(PostgreSQL: app schema)]
    M --> MDB[(PostgreSQL: mastra runtime)]
```

Key properties:

- **Deterministic-first**: an explainable classifier picks one of four routes; models may propose rows but deterministic code decides what is stored.
- **Provenance first-class**: every persisted bracket/concept carries document hash, page, row evidence and raw text.
- **Idempotent**: reprocessing a document supersedes its previous active tables inside one transaction; natural-key uniqueness prevents duplicate active rows; optional `Idempotency-Key` makes POST retries safe.
- **Quarantine**: insufficient-confidence documents end in `manual_review`; no partial publication of unvalidated data.
- **Bounded resources** (ADR 0008): per-page parallel vision extraction with a concurrency cap, LLM call timeouts, per-key rate limiting, durable queue-depth cap with `429`, and a stale-run recovery sweep.
- **Parallel batch ingestion** (ADR 0009): one `foreach` workflow drives the traditional pipeline per submitted document, up to a client-tunable concurrency that reserves slots from the global pipeline budget; per-item failures are isolated and never cancel the rest of the batch.

Details: [`docs/ingestion-pipeline.md`](docs/ingestion-pipeline.md), [`docs/c4-components.md`](docs/c4-components.md), [`docs/data-model.md`](docs/data-model.md).

## Local prerequisites

- Node.js >= 22.13, pnpm >= 10
- Docker (for local PostgreSQL)
- No LLM/API keys needed to build, test, or run the read API. Keys are required only to ingest LLM-routed fixtures locally.

```bash
cp .env.example .env          # local defaults point at docker-compose Postgres
docker compose up -d
pnpm install
pnpm db:migrate               # applies Drizzle migrations from empty DB
pnpm dev                      # http://localhost:4111  (Swagger UI at /swagger-ui)
```

`.env.production` holds deployed-environment values and is used explicitly via `--env-file` (never committed values; template structure in `.env.example`).

## Commands

| Task | Command |
|---|---|
| Unit tests | `pnpm test:unit` |
| Routing/workflow matrix tests | `pnpm test:workflow` |
| Integration tests (needs Docker PG) | `pnpm test:integration` |
| Golden replay tests (contract-exact rows) | `pnpm test:golden` |
| Live E2E contract verification (real models, opt-in) | `OPENCODE_API_KEY=… pnpm test:e2e:live` |
| Re-record golden snapshots (opt-in, real models) | `RUN_LIVE_GOLDEN=true pnpm exec tsx --env-file=.env scripts/db/record-golden.ts` |
| Regenerate native fixtures 01–03 | `pnpm fixtures:generate:native` |
| Regenerate scans 04–06 (OpenAI gpt-image-2) | `OPENAI_API_KEY=… pnpm fixtures:generate` |
| Ingest all fixtures (local, in-process) | `pnpm ingest:fixtures -- --reset` |
| Ingest against a deployment | `BASE_URL=… API_KEY=… pnpm exec tsx scripts/ingest-fixtures.ts -- --remote` |
| Verify golden expectations | `pnpm verify:golden` |
| Export/check OpenAPI contract | `BASE_URL=http://localhost:4111 pnpm openapi:export [-- --check]` |
| Typecheck / lint | `pnpm typecheck` / `pnpm lint` |
| Deploy | see [Deployment](#deployment) |

## API examples

```bash
# Platform liveness (built-in)
curl http://localhost:4111/health

# Readiness + database connectivity (application endpoint)
curl http://localhost:4111/v1/health

# List active tables (public)
curl "http://localhost:4111/v1/tax-tables?table_type=retencion_salarios&tax_year=2025"

# Table detail incl. provenance + ordered brackets
curl http://localhost:4111/v1/tax-tables/<tableId>

# Withholding concepts filtered
curl "http://localhost:4111/v1/withholding-concepts?concept_name=honorarios&filer_type=declarante&tax_year=2025"

# Start ingestion (protected, returns 202 immediately; Idempotency-Key optional)
curl -X POST http://localhost:4111/v1/ingestions \
  -H "Content-Type: application/json" -H "X-API-Key: $KEY" \
  -H "Idempotency-Key: my-retry-safe-key-1" \
  -d '{"documentReference":"fixture://01-native-clean.pdf"}'

# Poll status (protected): status, route, counts, validation score, trace link
curl -H "X-API-Key: $KEY" http://localhost:4111/v1/ingestions/<ingestionId>

# Batch ingestion (protected): up to 25 documents through one foreach workflow
curl -X POST http://localhost:4111/v1/ingestions/batch \
  -H "Content-Type: application/json" -H "X-API-Key: $KEY" \
  -H "Idempotency-Key: my-retry-safe-batch-1" \
  -d '{"documents":["fixture://01-native-clean.pdf","fixture://06-unusable.pdf"],"concurrency":2}'

# Poll batch status (protected): parent status + per-document children
curl -H "X-API-Key: $KEY" http://localhost:4111/v1/ingestions/batches/<batchId>
```

Response shape (all lists):

```json
{
  "data": [{ "id": "uuid", "tableType": "…", "source": { "documentId": "uuid", "page": 1, "evidence": "…" } }],
  "pagination": { "page": 1, "pageSize": 50, "total": 1 }
}
```

Full contract: [`docs/api-contract.md`](docs/api-contract.md), machine-readable at `docs/api/openapi.json`.

> **Extension (ADR 0009):** `POST /v1/ingestions/batch` ingests up to 25 documents through one `foreach` workflow with client-tunable, budget-clamped concurrency; `GET /v1/ingestions/batches/:batchId` aggregates per-document results. See [ADR 0009](docs/decisions/0009-parallel-batch-ingestion.md).

## Fixture matrix

| File | Route | Outcome | Content |
|---|---|---|---|
| `01-native-clean.pdf` | `native` | succeeded | Art. 383 E.T. ladder, aligned grid |
| `02-native-messy.pdf` | `text_llm` | succeeded | Art. 388 concepts, multiline/jittered cells |
| `03-text-extractable-irregular.pdf` | `text_llm` | succeeded | Mixed UVT/COP units, Colombian formats |
| `04-image-scan-clean.pdf` | `vision_llm` | succeeded | Image-only crisp scan |
| `05-image-scan-degraded.pdf` | `vision_llm` | succeeded/manual_review (threshold) | Skew+shadow+blur scan |
| `06-unusable.pdf` | `vision_llm` | manual_review | Rotated crop, unreadable |

Every digit comes from a seeded fixture contract (`scripts/fixture-data.ts`, ADR 0007) that drives the native PDFs, the gpt-image-2 prompts, and the checked-in expected records — golden tests assert persisted rows equal the contract exactly, and the opt-in live E2E suite asserts real models report exactly those numbers from the actual PDFs. Details: [`docs/fixture-matrix.md`](docs/fixture-matrix.md).

## Deployment

One-time: `mastra auth login` (or set `MASTRA_API_TOKEN`). Then:

```bash
APP_DATABASE_URL="$(grep '^APP_DATABASE_URL' .env.production | cut -d= -f2-)" pnpm db:migrate
mastra deploy --env-file .env.production
```

Railway variables expected in production: `APP_DATABASE_URL`, `MASTRA_DATABASE_URL`, `INGESTION_API_KEY`, `OPENCODE_API_KEY` (LLM routes). Storage isolation is schema-based (ADR 0006).

## Known limitations & scope boundaries

Intentional take-home boundaries (see APP.md “Explicit non-goals”): single in-process worker, `fixture://` inputs only, no frontend/chat UI, no human-review dashboard, no automatic DIAN sync, one shared Railway instance with schema-level isolation.

Additional known limits are tracked honestly in [`docs/evaluation/self-assessment.md`](docs/evaluation/self-assessment.md).
