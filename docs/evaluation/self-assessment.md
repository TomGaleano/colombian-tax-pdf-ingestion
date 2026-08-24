# Self-assessment

## Milestone: evaluation-driven hardening (bottlenecks, normalization, validation)

### What was implemented (this milestone)
Driven by the external 7.5/10 review; each item closes a flagged weakness.

- **Silent numeric corruption eliminated** (`PARSER_VERSION` 1.0.0 → 1.1.0): `parseColombianNumber` now *rejects loudly* ambiguous separator inputs — dot-only single-3-digit-group ("95.123", "44.797", "0.175") and comma equivalents ("1,2,3", "1,700", "12,345") throw `NumberNormalizationError` instead of coercing into plausible-but-wrong numbers. The annual UVT value keeps its own unambiguous parser (`normalizeUvtValueCop`) because a 5–6 figure COP-per-UVT amount written "46.096" has exactly one reading. Regression tests cover every reviewer example.
- **Bottleneck mitigation built, not just reasoned** (ADR 0008): vision pages extract with one bounded model call each in parallel (`VISION_PAGE_CONCURRENCY`, default 2) via `mapWithConcurrency`; all LLM calls carry `AbortSignal.timeout(LLM_TIMEOUT_MS)`; POST /v1/ingestions enforces a per-key sliding-window rate limit plus a durable queue-depth cap (`429`); optional `Idempotency-Key` makes network retries free; the supersede transaction takes `FOR UPDATE` locks and retries on residual unique-index collisions; a startup + periodic recovery sweep fails runs stranded in queued/running >2h.
- **`ingestion_runs.document_id` wired**: profile-pdf attaches the document id right after the upsert; GET /v1/ingestions/:id now always links the ingested document (regression-tested).
- **Validation gaps closed**: bounds checks now run on the COP column too (COP-only tables were previously unchecked); ladders require contiguity (lower = previous upper), not merely non-overlap; declared COP must equal `UVT × uvt_value_cop` within rounding tolerance for brackets and concept bases; ladder brackets require a rate; open-ended means absent in both columns; DB CHECKs mirror the COP non-negativity invariant (migration 0002).
- **Inverted "en adelante" clearing fixed**: any marker in raw text *or* formula clears the upper bound — previously formulaText mentions skipped the clearing entirely.
- **Year-drift orphaning closed**: `replaceDocumentTables` deactivates active rows whose source key the run no longer produces, so a re-labeled tax year cannot leave stale active tables.
- **API key hardening**: constant-time comparison (`timingSafeEqual`, padded buffers); the public dev fallback key is rejected at boot unless explicitly allowed for local dev (`ALLOW_DEV_INGESTION_KEY=true`) — NODE_ENV is unusable as a deployment signal because Mastra bakes `NODE_ENV=production` into every bundle.
- **Consistent error shapes**: Zod errors map to `{ path, message }[]` everywhere instead of raw issues leaking on some paths; fabricated pagination removed from the brackets endpoint (`{ data }` only); `page_size` query param ↔ `pageSize` response field documented as intentional (snake_case queries, camelCase bodies).
- **Dead code removed**: the five unused Mastra tools in `src/mastra/tools/` are gone; fire-and-forget uses the intended `startAsync()` API; workflow schemas derive from domain schemas, removing the triple-declared profile schema and all `as unknown as` casts between layers; positioned text items no longer persist through classification snapshots; `filingStatus` is retained end-to-end (column + API) instead of silently discarded.
- **Truthful CI**: the `openapi-drift` job boots the server against Postgres and really runs `pnpm openapi:export -- --check`; committed contract regenerated to match the served spec.
- **Health endpoint truth**: investigation showed the deployed `/health` returning `{"success":true}` was NOT a stale bundle — the Mastra platform registers its own built-in `/health` ahead of custom routes. The DB-probing readiness endpoint now lives at `/v1/health`, documented everywhere.

### Tests actually run and outcome
- `pnpm lint` && `pnpm typecheck` → clean.
- `pnpm test` → **120 passed, 5 skipped** (live E2E opt-in): unit 87 (number normalization 46 incl. ambiguity regressions, validation 19 incl. gap coverage, record normalizer 9, ingestion limits 5, classifier 8), routing matrix 6, integration 21 (incl. idempotency-key replay, 429 at capacity, document linkage, supersession chain, year-drift orphan cleanup, concurrent replace under `Promise.all`), golden replay 6 (contract-exact rows still green with per-page vision extraction).
- Live E2E remains opt-in (`RUN_LIVE_E2E=true`); no model calls on mandatory paths.

### Trade-offs accepted
- Single shared PostgreSQL instance (schema-level isolation) until a second Railway DB is attached (ADR 0006 upgrade path).
- Explicit-schema prompting instead of gateway structured outputs (gateway limitation); repair retry plus bounded extraction retry bound nondeterminism.
- Fire-and-forget background execution for the 202 contract — durable rows make this safe at this scale (ADR 0002), and the queue-depth cap bounds concurrent pipelines by counting those rows.
- Vision model is `deepseek-v4-flash-vision-exp`, not `gpt-5.6-luna`, due to gateway image rejection (ADR 0003).
- Ambiguous number strings now fail closed: a source that genuinely writes a lone "44.797"-style COP amount outside the UVT-value context needs an explicit comma decimal ("44.797,00") or multi-group form. Failing loudly was judged strictly better than silent coercion for a tax service.

### Known limitations
- Built-in Mastra endpoints appear in the served OpenAPI document alongside custom routes; they are auth-protected but not removable from the generated spec. `/health` itself is platform-owned (`{"success":true}`); readiness probing lives at `/v1/health`.
- Per-page vision extraction changes multi-page behavior: recorded adapter snapshots represent whole-document results, so re-recording goldens after adding multi-page scan fixtures requires per-page recordings (current fixtures are single-page scans and replay unchanged).
- No retry/backoff around transient DB failures inside steps; workflow failure marks the run failed with reason (recovery sweep cleans stranded rows).
- Production currently holds two ingestion generations (pre- and post-reseed fixtures) as distinct documents; a clean evaluator run can `--reset` locally, but production history is intentionally retained as audit evidence. Production was redeployed after this milestone and verified live (see Deployment verification below); documented shape differences (`/v1/health`, `Idempotency-Key`) are live.
- Live E2E and live golden recording consume opencode-go quota and take ~5 minutes; they are strictly opt-in.

### Unverified assumptions
None material remaining. Platform runtime, deploy bundling of fixtures, live routing, extraction, persistence, and read paths were verified empirically in prior milestones; this milestone's additions are covered by the expanded unit/integration/golden suites and by the post-deploy live checks recorded above.

### Confidence level
High (0.93). Every acceptance criterion has executed evidence; the three previously weak spots — parallelism, admission control, normalization edge cases — now have deterministic implementations with regression tests rather than reasoning alone.

---

## Milestone: contract-driven hardening + live E2E

### What was implemented
- **Seeded fixture contracts** (ADR 0007): `scripts/fixture-data.ts` is the single source of truth for every fixture digit (Mulberry32 seed 20260823, Gaussian sampling). All three representations derive from it — native PDFs, gpt-image-2 prompts (exact canonical transcription block), and `fixtures/expected/*.contract.json` with `expectedRecords` + hashes. Manifest links `contractPath`/`contractHash`/`contractRecordCount`/`pdfSha256`.
- **Exact-row verification**: golden replay now compares every persisted bracket/concept against the contract (bounds, rates, bases, COP derivations, provenance) in addition to canonical summaries; a per-test adapter-override reset removes mock leakage.
- **Live E2E suite** (`tests/e2e/live-fixtures.test.ts`, `RUN_LIVE_E2E=true`, `pnpm test:e2e:live`): real mimo/deepseek calls against the actual checked-in PDFs; every seeded number must be reported in the correct schema and persisted exactly; fixture 06 must quarantine.
- **Bounded extraction retry**: text/vision steps spend one retry when `isPublishableProposal` (deterministic normalize+validate pre-check) fails; authoritative gates unchanged. Added after a stochastic vision misread quarantined a readable scan.
- **COP derivation**: normalizer computes `income_lower_cop`/`income_upper_cop`/`min_base_cop` from UVT via the declared annual UVT (ADR 0004 made concrete); `"en adelante"` proposals are schema-accepted then nulled.
- **Provider switch**: scan-fixture images moved from Gemini (quota-blocked) to OpenAI `gpt-image-2` via plain `fetch` on `v1/images/generations`; deterministic degradation remains the fallback. `@google/genai` removed.
- **Vision render clamp**: page rendering caps at 2000px longest edge to bound vision payload size/latency.
- **Redeploy**: production rebuilt with contract-driven fixtures and re-ingested remotely; outcomes reproduced (01–05 succeeded, 06 manual_review). Old and new ingestion generations coexist in production by design — regenerated PDFs have different SHA-256s, hence are distinct documents with their own active tables (supersession is per-document).

### Root causes found by the verification loop (from operator-provided scan screenshots)
1. The degraded-scan prompt omitted one contract row (4 of 5 concepts) — the vision model faithfully read an incomplete table.
2. Golden tests replayed model output without comparing it to any source, so wrong digits could pass CI indefinitely.
Both are now structurally impossible: prompts are built from the contract, and CI asserts persisted rows equal the contract.

### Tests actually run and outcome
- `pnpm test` → **71 passed, 5 skipped** at that milestone (live E2E opt-in): unit 45, routing matrix 6, integration 14, golden replay 6 (now with exact contract-row assertions). Superseded by the current milestone count above.
- `pnpm test:e2e:live` → **5/5** with fresh real-model calls: 02 (10/10 concepts), 03 (4/4 brackets), 04 (7/7 from the gpt-image-2 clean scan), 05 (10/10 from the degraded scan), 06 quarantined.
- `RUN_LIVE_GOLDEN=true … record-golden.ts` re-recorded all adapter snapshots (`{ text, images }`, final attempt per method) and canonical results against real models.
- Production: `mastra deploy --env-file .env.production --yes` succeeded; remote ingest of all six fixtures reproduced manifest outcomes; GETs verified over HTTPS (filtered concepts return verbatim evidence; new seeded values visible, e.g. Servicios base 5 UVT @ 0.067).

### Trade-offs accepted
- Single shared PostgreSQL instance (schema-level isolation) until a second Railway DB is attached (ADR 0006 upgrade path).
- Explicit-schema prompting instead of gateway structured outputs (gateway limitation); repair retry plus bounded extraction retry bound nondeterminism.
- Fire-and-forget background execution for the 202 contract — durable rows make this safe at this scale (ADR 0002).
- Vision model is `deepseek-v4-flash-vision-exp`, not `gpt-5.6-luna`, due to gateway image rejection (ADR 0003).
- Image regeneration is a loop (generate → live E2E → re-record) because pixels are nondeterministic; the contract hash + verification step are the guarantee, not the image API.

### Known limitations
- Built-in Mastra endpoints appear in the served OpenAPI document alongside custom routes; they are auth-protected but not removable from the generated spec.
- No retry/backoff around transient DB failures inside steps; workflow failure marks the run failed with reason.
- Production currently holds two ingestion generations (pre- and post-reseed fixtures) as distinct documents; a clean evaluator run can `--reset` locally, but production history is intentionally retained as audit evidence.
- Live E2E and live golden recording consume opencode-go quota and take ~5 minutes; they are strictly opt-in.

### Deployment verification (post-hardening)
Migration 0002 applied to Railway (`idempotency_key`, `filing_status`, COP CHECKs), then `mastra deploy --env-file .env.production --yes` succeeded. Live checks over HTTPS: platform `/health` liveness, `/v1/health` readiness with database up, fixture 01 ingestion → `succeeded` / native / 7 accepted / `parserVersion 1.1.0` / document linked in run status, `Idempotency-Key` retry returned the same run with `reused:true`, committed OpenAPI contract matches the served spec (`--check` green), and GET tax-tables serves persisted rows.

### Unverified assumptions
None material remaining. Platform runtime, deploy bundling of fixtures, live routing, extraction, persistence, and read paths were all verified empirically.

### Confidence level
High (0.92). Every acceptance criterion has executed evidence; the residual uncertainty is ordinary model nondeterminism, which the bounded retry plus contract-exact CI assertions detect rather than hide.
