# Ingestion pipeline

## Workflow shape

`ingest-tax-document` (Mastra workflow, id `ingest-tax-document`):

```
profile-pdf → classify-route → branch ─ extract-native        ┐
                                              normalize-text-llm │
                                              extract-vision-llm ├→ map(merge) → normalize-tax-records
                                              quarantine-manual-review ┘            → validate-tax-records
                                                                                    → persist-tax-records
                                                                                    → finalize-ingestion
```

Every branch emits the same `ExtractionOutcome`; the merge step re-joins the classification context so downstream steps are route-agnostic.

## Step responsibilities

| Step | Responsibility |
|---|---|
| `profile-pdf` | Read fixture bytes; SHA-256; per-page text stats, printable ratio, table candidates, **column consistency**; upsert `source_documents` before extraction; mark run `running` and link the run to the document (`ingestion_runs.document_id`). Positioned items live on this step's result only — classification and persistence snapshots never carry raw page geometry. |
| `classify-route` | Deterministic decision with stored thresholds + reasons; updates document route/confidence. Never uses an LLM. |
| `extract-native` | Reconstruct rows from positioned text items (read from the profile step result); range-label aware (`0-95`, `en adelante`); infers legal basis/decree/year/UVT from page text. |
| `normalize-text-llm` | Page-tagged text → `mimo-v2.5` with explicit JSON schema prompt; local Zod validation with one repair retry; failures become review reasons, never crashes. One **bounded retry** is spent when the deterministic pre-check (`isPublishableProposal`) cannot accept the first proposal. Single call: the cheap text model gets the whole document context. |
| `extract-vision-llm` | Render only the needed pages (MuPDF WASM, clamped to ≤2000px longest edge). Pages are extracted **one model call each, in parallel up to `VISION_PAGE_CONCURRENCY` (default 2)** instead of one giant batched request; every call carries an `LLM_TIMEOUT_MS` (default 90s) abort so a hung provider cannot block the run; a page yielding zero records gets exactly one retry; if the merged proposal still fails the deterministic pre-check, one extra whole-document attempt is spent. |
| `quarantine-manual-review` | Classifier said manual_review: carries reasons, zero records. |
| `normalize-tax-records` | Colombian numbers (`1.700,00`), percent→decimal (`19%`→`0.19`), unit suffixes (`4 UVT`), open-ended upper bounds ("en adelante" in raw text *or* formula) → NULL; **derives COP from UVT** via the table's declared annual UVT when the source omits COP; merges multi-page results by natural key; preserves raw evidence untouched; retains per-row `filingStatus`. Ambiguous separator inputs ("95.123", "0.175", "1,2,3") are **rejected loudly** as normalization errors, never coerced. |
| `validate-tax-records` | Authoritative gate (below). Computes score = accepted/proposed records; publishable requires zero errors AND score ≥ 0.7 AND no normalization errors AND not review mode. |
| `persist-tax-records` | Only when publishable: transaction supersede-then-insert via repositories (row-locked + retried, see data-model). Otherwise records skippedReason. |
| `finalize-ingestion` | Terminal status `succeeded | partial | failed | manual_review`, counters, model/parser/prompt versions, review/failure reasons on the durable run row. |

## Routing thresholds (stored on every decision)

| Signal | Threshold |
|---|---|
| avg text chars/page | ≥ 200 |
| printable char ratio | ≥ 0.6 |
| native parse confidence (structural strength × column consistency) | ≥ 0.7 and ≥1 table candidate |

Decision logic:

- unreadable / 0 pages → `manual_review`
- no usable text layer → `vision_llm`
- usable text + strong native parse + tables → `native`
- otherwise → `text_llm`

Confidence reflects distance from the boundaries; rationale strings are persisted in `source_documents.metadata` and the run row.

## Validation gates (deterministic — models cannot bypass)

Always enforced:
- required metadata: `legal_basis`, `tax_year`, table type
- non-negative bounds; `lower ≤ upper` — on **both** the UVT and the COP column, so COP-only tables are fully protected
- rates within `[0,1]` after normalization
- provenance: page + verbatim evidence on every record
- COP values present ⇒ declared annual UVT value
- declared COP consistent with `UVT × uvt_value_cop` (brackets and concept minimum bases) within rounding tolerance
- duplicate concept identity rejection

Progressive ladders only (`renta_personas_naturales`, `retencion_salarios`):
- brackets ordered by `range_order`, **contiguous** (each lower equals the previous upper), no overlaps, open-ended only on final bracket, and a marginal rate on every bracket. Ladders chain on the UVT column when present, otherwise on the COP column, so COP-only ladders receive the same protection.

Flat-rate tables (`ganancias_ocasionales`, concept tables) may hold independent ranges; their individual bounds/rates/consistency are still validated.

## Bottleneck mitigation (ADR 0008)

- Vision extraction fans out per page with bounded concurrency (`VISION_PAGE_CONCURRENCY`, default 2) instead of one batched multi-image request.
- Every LLM call aborts after `LLM_TIMEOUT_MS` (default 90s); hung providers can no longer block a run indefinitely.
- POST /v1/ingestions enforces a per-key sliding-window rate limit (`INGESTION_RATE_LIMIT`, default 60/min) and a durable queue-depth cap (`INGESTION_CONCURRENCY`, default 2 queued/running pipelines) with `429` responses.
- Optional `Idempotency-Key` header makes network retries safe.
- A startup + periodic recovery sweep marks runs stranded in `queued`/`running` beyond 2 hours as `failed` so a crashed worker cannot strand rows forever.

## Parallel batch ingestion (ADR 0009)

`POST /v1/ingestions/batch` accepts up to `MAX_BATCH_SIZE` (25) fixture references and drives the traditional single-document pipeline for each through one Mastra workflow:

```
batch-ingest-documents
  .map(items)
  .foreach(ingest-one-document, { concurrency: per-run resolver })
  .then(finalize-batch)
```

- **Foreach body**: `ingest-one-document` invokes `ingest-tax-document` exactly as the single route does (`createRun()` + `start()`), so every durability property applies per item. The try/catch here is the isolation boundary — a failing document finalizes its own run row as `failed` and reports an item result instead of cancelling siblings (Mastra foreach kills its queue when a child entry fails, so the wrapper never rethrows).
- **Concurrency**: resolved at execution time from run input via a `ForeachConcurrencyResolver` (workflow graphs are shared across runs; only a resolver may vary concurrency safely), clamped to `MAX_BATCH_CONCURRENCY` (4) and the global budget. Default 2.
- **Admission**: batches reserve their declared concurrency from the global `INGESTION_CONCURRENCY` budget up front — standalone runs count one slot each, active batches their declared concurrency. Worst-case model pressure is therefore bounded at `batch_concurrency × VISION_PAGE_CONCURRENCY` simultaneous LLM calls.
- **State**: one transaction inserts the `batch` parent plus queued children (`run_kind`, `batch_id`, `batch_concurrency` columns); children adopt the full single-run lifecycle, so finalize/supersession/recovery behave unchanged. The parent's status derives deterministically from child results after the foreach completes.


## Quarantine behavior

`manual_review` is reached two ways:

1. Classifier route (unreadable input).
2. Any downstream gate: adapter unconfigured/failed, extraction empty, normalization errors, validation below threshold, rejected tables.

In every case: run status `manual_review`, accepted count stays 0, nothing is written to tax tables, and `review_reasons` lists machine-readable causes. Fixture 06 exercises path 2.

## Observability linkage

`ingestion_runs.mastra_trace_id` stores the Mastra workflow `runId`, joining durable application state with Mastra traces (Studio/platform). Step-level metadata (document hash, route, confidence, counts, versions) is attached at finalize.

## Fixture verification loop

Fixtures are generated from seeded contracts (ADR 0007). When fixture data or prompts change:

1. `pnpm fixtures:generate:native` (or `OPENAI_API_KEY=… pnpm fixtures:generate` for photorealistic scans) — regenerates PDFs, `fixtures/expected/*.contract.json`, and manifest links.
2. `RUN_LIVE_GOLDEN=true pnpm exec tsx --env-file=.env scripts/db/record-golden.ts` — re-records adapter snapshots (`{ text, images }`, final attempt per method) and canonical results against real models. Explicit flag required; the script never goes live implicitly.
3. `pnpm test:golden` — mocked replay must reproduce every contract row.
4. `pnpm test:e2e:live` — fresh real-model calls against the actual PDFs must reproduce every seeded value (opt-in).
