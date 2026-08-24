# Self-assessment

## Milestone: contract-driven hardening + live E2E (final)

### What was implemented (this milestone)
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
- `pnpm test` → **71 passed, 5 skipped** (live E2E opt-in): unit 45, routing matrix 6, integration 14, golden replay 6 (now with exact contract-row assertions).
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

### Unverified assumptions
None material remaining. Platform runtime, deploy bundling of fixtures, live routing, extraction, persistence, and read paths were all verified empirically.

### Confidence level
High (0.92). Every acceptance criterion has executed evidence; the residual uncertainty is ordinary model nondeterminism, which the bounded retry plus contract-exact CI assertions detect rather than hide.
