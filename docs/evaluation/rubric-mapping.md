# Rubric mapping

| Requirement | Evidence | Status | Confidence |
|---|---|---|---|
| Deployed URL | `mastra deploy --env-file .env.production` to Mastra Platform; https://colombian-tax-pdf-ingestion.server.mastra.cloud (Studio: …studio.mastra.cloud); health + GETs verified over HTTPS | deployed & live-verified | high |
| Store parsed records in PostgreSQL | Drizzle schema + migrations (`src/infrastructure/database/`), repositories, integration tests asserting persisted rows; golden replay additionally compares every persisted row against the seeded contract | implemented & tested | high |
| GET endpoints return persisted data | `src/mastra/routes/*`, integration tests over real handlers + live HTTPS checks against the deployment (tables, brackets, filtered concepts with evidence) | implemented & live-verified | high |
| C4 Components diagram | `docs/c4-components.md` (Mermaid C4) | done | high |
| Unknown-PDF handling (routing + quarantine) | Fixture matrix + classifier thresholds + quarantine path; `tests/workflow/routing.test.ts`, golden replay of fixture 06 → manual_review with accepted=0 and zero active rows | implemented & tested | high |
| Idempotent ingestion | sha256 unique + partial unique natural key; supersede-then-insert transaction; integration test re-runs fixture 01 and asserts no duplicate active rows; distinct documents (new fixture hashes) correctly coexist as new versions in production | implemented & tested (local + live) | high |
| Provenance on every record | source_page/source_row/source_evidence/raw_text columns; API exposes `source{}` blocks; contract assertions require non-empty evidence per row | implemented & tested | high |
| 202 async ingestion contract | POST returns 202 with ingestionId without awaiting pipeline; status polled from DB; verified locally and against the deployment | live-verified | high |
| Deterministic validation gates models | `tax-validation.service.ts`; unit + workflow tests incl. rejection cases; contract comparisons run after validation, so gates cannot be bypassed by fixtures either | implemented & tested | high |
| Colombian normalization | number/percent/UVT services + unit tests; normalizer derives COP from UVT (ADR 0004/0007); "en adelante" accepted then nulled | implemented & tested | high |
| Fixture numbers are the numbers models report | Seeded contracts (ADR 0007): `fixtures/expected/*.contract.json` + exact-row golden replay + `pnpm test:e2e:live` (real models on actual PDFs, 5/5 incl. degraded scan) | implemented & live-verified | high |
| Observability linkage | `ingestion_runs.mastra_trace_id` = Mastra runId; storage+platform exporters configured; Studio reachable for deployed runs | implemented | medium-high |
| OpenAPI contract & drift check | `/api/openapi.json`, committed snapshot `docs/api/openapi.json`, `pnpm openapi:export -- --check` | done | high |
| Migrations from empty DB | `scripts/db-migrate.ts`; reset helper proves fresh apply in CI-style runs; executed against Railway before deploy | tested (local + Railway) | high |
| Tests pass locally and in CI | 76 tests: 71 passing + 5 opt-in live E2E (skipped by default); CI workflow defined (`.github/workflows/ci.yml`) — repo intentionally local-only per operator decision | local green; CI YAML unpushed | high (local) |
| README/docs accuracy | This docs set, updated after the contract-driven hardening; self-assessment records exactly what was verified and how | maintained | high |

Confidence legend: statements reflect verification level actually performed (unit / integration / live / deployed), not intent.
