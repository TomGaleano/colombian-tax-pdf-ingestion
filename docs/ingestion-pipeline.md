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
| `profile-pdf` | Read fixture bytes; SHA-256; per-page text stats, printable ratio, table candidates, **column consistency**; upsert `source_documents` before extraction; mark run `running`. |
| `classify-route` | Deterministic decision with stored thresholds + reasons; updates document route/confidence. Never uses an LLM. |
| `extract-native` | Reconstruct rows from positioned text items; range-label aware (`0-95`, `en adelante`); infers legal basis/decree/year/UVT from page text. |
| `normalize-text-llm` | Page-tagged text → `mimo-v2.5` with explicit JSON schema prompt; local Zod validation with one repair retry; failures become review reasons, never crashes. One **bounded retry** is spent when the deterministic pre-check (`isPublishableProposal`) cannot accept the first proposal. |
| `extract-vision-llm` | Render only the needed pages (MuPDF WASM, clamped to ≤2000px longest edge) → vision model with same contract. Same bounded retry applies, because vision reads are stochastic. |
| `quarantine-manual-review` | Classifier said manual_review: carries reasons, zero records. |
| `normalize-tax-records` | Colombian numbers (`1.700,00`), percent→decimal (`19%`→`0.19`), unit suffixes (`4 UVT`), open-ended upper bounds ("en adelante") → NULL; **derives COP from UVT** via the table's declared annual UVT when the source omits COP; merges multi-page results by natural key; preserves raw evidence untouched. |
| `validate-tax-records` | Authoritative gate (below). Computes score = accepted/proposed records; publishable requires zero errors AND score ≥ 0.7 AND no normalization errors AND not review mode. |
| `persist-tax-records` | Only when publishable: transaction supersede-then-insert via repositories. Otherwise records skippedReason. |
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
- non-negative bounds; `lower ≤ upper`
- rates within `[0,1]` after normalization
- provenance: page + verbatim evidence on every record
- COP values present ⇒ declared annual UVT value
- duplicate concept identity rejection

Progressive ladders only (`renta_personas_naturales`, `retencion_salarios`):
- brackets ordered by `range_order`, no overlaps, open-ended only on final bracket.

Flat-rate tables (`ganancias_ocasionales`, concept tables) may hold independent ranges.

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
