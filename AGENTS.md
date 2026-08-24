# AGENTS.md

Operating rules for agents working in this repository. Read `APP.md` (the source brief) plus relevant ADRs in `docs/decisions/` before coding.

## Layout conventions
- `src/mastra/` — framework wiring only (routes, workflow, tools, middleware). No business rules.
- `src/domain/` — entities, Zod schemas, deterministic services (normalization, validation, classification). No framework imports.
- `src/infrastructure/` — database (Drizzle), PDF processing, LLM adapters.
- `scripts/` — fixture generation, migration runner, ingestion CLI, golden verification, OpenAPI export.
- `fixtures/` — generated PDFs + manifests + expected outputs (committed).
- `tests/{unit,workflow,integration,golden,e2e}` — Vitest. `tests/e2e` is opt-in live verification (`RUN_LIVE_E2E=true`) and must never run models by default.

## Hard rules
1. Deterministic code is authoritative: never let model output bypass `tax-validation.service.ts`; never downgrade validation to make a fixture pass.
2. Every persisted record keeps page + verbatim evidence; raw evidence is immutable after storage.
3. Ingestion stays idempotent: supersede-then-insert inside one transaction; respect the partial unique index `(document_id, source_key) WHERE is_active = 1`.
4. Application SQL lives only in the `app` schema. Never touch Mastra-owned tables from app migrations (ADR 0006).
5. Keep provider credentials out of Git: `.env*` files except `.env.example` are ignored. `.env.production` must never be committed with real values — it currently holds secrets and MUST remain ignored (verify before any commit).
6. No model calls on mandatory local test paths: use recorded adapters (`fixtures/expected/*.adapter.json`) or mocks; live runs are opt-in via `RUN_LIVE_GOLDEN=true` (recording) and `RUN_LIVE_E2E=true` (live E2E).
7. Add tests in the same change as functional code; update ADRs/docs in the same change as architectural decisions.
8. Use installed Mastra APIs; verify against node_modules types or mastra.ai docs rather than inventing config fields.
9. Bump `PARSER_VERSION` / `PROMPT_VERSION` (src/domain/constants/taxonomy.ts) when parsing logic or prompts change.
10. Fixture numbers have one source of truth: `scripts/fixture-data.ts` (seeded contracts, ADR 0007). Never hand-edit PDFs, prompts, or `fixtures/expected/*.contract.json` — change the contract, then regenerate (`pnpm fixtures:generate:native`, optionally scans with `OPENAI_API_KEY`, then `RUN_LIVE_GOLDEN=true … record-golden.ts`). Adapter snapshots are `{ text, images }` objects (final attempt per method).
11. Before declaring done: `pnpm lint && pnpm typecheck && pnpm test`.

## Environment
- Local dev DB: docker-compose PostgreSQL at localhost:54329 (`.env` points there).
- Deploy values: `.env.production` (never commit real secrets).
- Models via opencode-go gateway (`OPENCODE_API_KEY`): text = `mimo-v2.5`, vision = `deepseek-v4-flash-vision-exp` (see ADR 0003 for why not luna).
