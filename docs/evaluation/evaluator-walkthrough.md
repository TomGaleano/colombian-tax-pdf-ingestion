# Evaluator walkthrough

1. **Deployed service URL** — https://colombian-tax-pdf-ingestion.server.mastra.cloud
   Studio: https://colombian-tax-pdf-ingestion.studio.mastra.cloud (pick an ingestion run id from step 6 to see its trace)
2. **API/OpenAPI** — `<base>/api/openapi.json` and Swagger UI at `<base>/swagger-ui`.
3. **Start locally**
   ```bash
   docker compose up -d && pnpm install && pnpm db:migrate
   pnpm dev            # http://localhost:4111
   ```
   No API keys required for local runs/tests of the read API.
4. **Run migrations** — `pnpm db:migrate` (uses `APP_DATABASE_URL`; from empty DB is supported).
5. **Trigger fixture ingestion**
   ```bash
   pnpm ingest:fixtures -- --reset          # in-process, all six fixtures, resets app schema first
   # or against a deployment:
   BASE_URL=<url> API_KEY=<key> pnpm exec tsx scripts/ingest-fixtures.ts -- --remote
   ```
6. **Call the GET endpoints**
   ```bash
   curl "https://colombian-tax-pdf-ingestion.server.mastra.cloud/v1/tax-tables?table_type=retencion_salarios&tax_year=2025"
   curl "https://colombian-tax-pdf-ingestion.server.mastra.cloud/v1/withholding-concepts?concept_name=honorarios&filer_type=declarante&tax_year=2025"
   curl https://colombian-tax-pdf-ingestion.server.mastra.cloud/v1/tax-tables/<tableId>      # provenance + brackets
   curl https://colombian-tax-pdf-ingestion.server.mastra.cloud/v1/health                   # readiness + DB connectivity
   ```
   Note on health: the Mastra platform serves its own built-in `GET /health` (`{"success":true}`) ahead of custom routes, so the application's DB-probing readiness endpoint lives at `/v1/health` (see ADR 0008).
7. **Inspect the workflow trace** — every `GET /v1/ingestions/:id` response includes `trace.mastraRunId`. With the same run id open Mastra Studio (local: http://localhost:4111, or the Studio URL above; Workflows → ingest-tax-document) or the platform observability view to see step-by-step spans.
8. **Verify the fixture contracts** (what makes the numbers trustworthy):
   ```bash
   pnpm test:golden        # credential-free: replays fixtures, asserts persisted rows equal the seeded contracts
   pnpm test:e2e:live      # opt-in (RUN_LIVE_E2E=true, OPENCODE_API_KEY): real models must read every seeded value from the actual PDFs
   ```
   Contracts live in `fixtures/expected/<file>.contract.json`; `scripts/db/probe-vision-contract.ts <file>` prints a per-row contract-vs-actual diff for any scan.
9. **Re-record goldens after changing fixtures/prompts** (explicit opt-in):
   ```bash
   RUN_LIVE_GOLDEN=true pnpm exec tsx --env-file=.env scripts/db/record-golden.ts
   ```
10. **Intentional scope boundaries** — single-process worker (ADR 0002), `fixture://` inputs only, schema-level DB isolation with two-database upgrade path (ADR 0006), seeded contract fixtures with deterministic + photorealistic producers (ADR 0005/0007), no review UI/frontend.

Useful extras:
- OpenAPI drift check: `BASE_URL=<base> pnpm openapi:export -- --check` — CI runs this same check against a booted server on every push (`.github/workflows/ci.yml`, `openapi-drift` job).
- Production note: the deployment currently holds two ingestion generations (pre- and post-contract-reseed) as distinct documents — regenerated fixtures have different SHA-256 hashes, so they are intentionally distinct documents, each with its own active tables. A fresh database shows only the current generation.
