# Parallel processing, bottleneck mitigation and ingestion limits

## Status

Accepted

## Context

The evaluation of this repository flagged criterion 3 ("parallel processing and bottleneck
mitigation") as mostly reasoned rather than built:

- Extraction was fully sequential; vision pages rendered in a loop and went out in one batched
  multi-image call. No per-page parallelism existed anywhere in the pipeline.
- LLM calls had no timeout or abort signal: a hung provider could block a run forever.
- POST /v1/ingestions had no admission control: a key holder could fire unlimited concurrent
  ingestions, and there was no queue-depth control.
- Network retries of POST duplicated expensive LLM work (no idempotency key).
- The supersede transaction had no row locking: concurrent ingests of the same document could race
  into a partial-unique-index violation with no retry.
- Runs stranded in `queued`/`running` after a worker crash stayed that way forever.

ADR 0002 keeps ingestion in one process on purpose; these gaps are addressable without changing
that topology.

## Decision

1. **Per-page parallel vision extraction.** `extract-vision-llm` issues one bounded model call per
   selected page and runs them concurrently up to `VISION_PAGE_CONCURRENCY` (default 2,
   env-overridable). Per-page results are merged by "declared metadata wins" plus record
   concatenation (`mergeExtractionResults`). Pages yielding zero records get exactly one retry;
   if the merged proposal still fails `isPublishableProposal`, one extra whole-document attempt is
   spent — preserving the previous bounded-retry budget.
2. **LLM timeouts.** Every structured generation call passes `abortSignal:
   AbortSignal.timeout(LLM_TIMEOUT_MS)` (default 90s) to the AI SDK, so hung providers abort the
   attempt instead of blocking the run.
3. **Admission control on POST /v1/ingestions** (both respond `429`):
   - a per-key sliding-window rate limit (`INGESTION_RATE_LIMIT`, default 60/min);
   - a durable queue-depth cap: new pipelines are refused while
     `count(queued|running runs) >= INGESTION_CONCURRENCY` (default 2). Counting durable rows
     (rather than an in-memory semaphore) keeps the cap truthful because workflows start
     fire-and-forget via `startAsync()`.
4. **Idempotency keys.** Clients may send `Idempotency-Key`; the value is unique across
   `ingestion_runs`, so retried POSTs return the original run instead of duplicating work. Insert
   races resolve to the first run.
5. **Concurrency-safe supersede transaction.** `replaceDocumentTables` locks all active rows of the
   document with `SELECT … FOR UPDATE` before supersede-then-insert, deactivates any active row
   whose source key the run no longer produces (closing the year-drift orphan), and retries the
   whole transaction on a residual `23505` unique violation.
6. **Crash recovery sweep.** On boot and every 15 minutes (skipped under test runtimes), runs still
   `queued`/`running` after 2 hours are marked `failed` with an explanatory reason.
7. **State-bloat reduction.** Positioned text items are carried only by the profile step result;
   classification and later steps carry derived signals only. Workflow schemas are derived from the
   domain Zod schemas instead of redeclaring them, eliminating the `as unknown as` casts between
   layers.
8. **Readiness probe moved to `/v1/health`.** The Mastra platform registers its own built-in
   `GET /health` (`{"success":true}`) ahead of custom routes, so the DB-probing endpoint now lives
   at `/v1/health`; `/health` remains the platform liveness signal.

## Alternatives considered

- **One batched multi-image vision call with parallelism elsewhere**: rejected — batching couples
  pages into a single failure domain, inflates per-call token cost, and cannot be retried per page.
- **External queue (Redis/BullMQ) for depth control**: rejected for the take-home scope (ADR 0002);
  the durable-runs table already is the queue, and counting it gives the same signal without new
  infrastructure.
- **In-memory semaphore as the concurrency cap**: rejected — `startAsync()` returns before the
  pipeline finishes, so a handler-scoped semaphore would release too early and not bound actual
  pipeline depth.
- **NODE_ENV-based production key guard**: rejected — Mastra's bundler bakes
  `NODE_ENV=production` into dev bundles too; the public-dev-key ban therefore keys off the key
  value itself with an explicit local opt-out (`ALLOW_DEV_INGESTION_KEY=true`).

## Consequences

- Multi-page scans extract roughly `pages / VISION_PAGE_CONCURRENCY` times faster wall-clock, at
  the cost of more provider calls (same total tokens).
- Overloaded deployments shed load explicitly (`429`) instead of piling up unbounded background
  work.
- Retried POSTs are free; clients that want distinct runs must use distinct keys (or no key).
- Concurrent ingests of one document serialize instead of failing; the loser's insert retries once
  and supersedes cleanly.
- Crashed workers leave recoverable state, not stranded rows.
- `/health` semantics changed for consumers: detailed readiness now requires `/v1/health`.

## Evidence / validation

- Unit tests: strict number normalization regressions (`tests/unit/number-normalization.test.ts`),
  record-normalizer behavior incl. "en adelante" clearing and merge
  (`tests/unit/record-normalizer.test.ts`), validation gap coverage incl. COP-only bounds,
  contiguity, COP×UVT consistency and `isPublishableProposal`
  (`tests/unit/tax-validation.test.ts`), rate window + queue-cap admission
  (`tests/unit/ingestion-limits.test.ts`).
- Integration tests: idempotency-key replay, 429 at queue capacity, `document_id` linkage on GET
  run status (`tests/integration/api-routes.test.ts`); supersession linkage, year-drift orphan
  cleanup, concurrent `replaceDocumentTables` under `Promise.all`
  (`tests/integration/workflow-persistence.test.ts`).
- Golden replay stays green with per-page vision extraction against recorded snapshots.
