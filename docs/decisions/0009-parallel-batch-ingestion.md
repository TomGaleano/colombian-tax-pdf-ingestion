# Parallel batch ingestion with foreach and slot-based admission

## Status

Accepted

## Context

ADR 0008 bounded a single ingestion pipeline (per-page vision parallelism, timeouts,
queue-depth admission) but left cross-document parallelism to clients firing repeated
`POST /v1/ingestions`. With `INGESTION_CONCURRENCY = 2`, submitting N documents meant
N round trips, N-1 of which were rejected with `429` until slots freed - there was no
way to say "ingest these 20 files" as one operation.

The framework already ships the right primitive: Mastra workflows support
`.foreach(stepOrWorkflow, { concurrency })` over an array input, including nested
workflows, with per-run concurrency resolvable at execution time from run input
(graphs are shared across runs; only a resolver can vary concurrency safely).

Constraints carried over from ADRs 0002/0006/0008:

- one process, durable `ingestion_runs` rows are the queue;
- every submitted document must reach a terminal run status (recovery sweep as backstop);
- the global pipeline budget (`INGESTION_CONCURRENCY`) must stay truthful.

## Decision

1. **Batch workflow** (`batch-ingest-documents.workflow.ts`). Input is
   `{ batchRunId, concurrency, items[] }`; a `.map()` exposes the items array and
   `.foreach(ingestOneDocumentStep, { concurrency })` drives it.
   `concurrency` is resolved **per run** from the workflow input via a
   `ForeachConcurrencyResolver` and clamped by `clampBatchConcurrency` against
   `MAX_BATCH_CONCURRENCY` (4) and the global budget.
2. **Per-item isolation via a wrapper step, not direct nesting.**
   `.foreach(ingestTaxDocumentWorkflow)` was rejected: the engine treats a failed
   child entry as fatal for the foreach and kills its queue, so one unreadable PDF
   would cancel the remaining documents. Instead each iteration runs
   `ingestOneDocumentStep`, which invokes the *traditional* single-document workflow
   exactly as the API route does (`createRun()` + `start()`) inside try/catch. Hard
   failures finalize that item's run row as `failed` and surface as an item result -
   foreach never sees a failure, so every submitted document is processed.
   The single-document pipeline itself is untouched.
3. **Durable batch model** (migration 0003). `ingestion_runs` gains
   `run_kind ('single'|'batch'|'batch_item')`, `batch_id` (self-referencing FK), and
   `batch_concurrency`. `POST /v1/ingestions/batch` creates the parent plus one queued
   child per document **in one transaction**; children keep the full single-run
   lifecycle so `GET /v1/ingestions/:id`, finalize logic, supersession and the stale-run
   sweep work unchanged. The parent's terminal status derives deterministically from
   child results (`deriveBatchStatus`: all failed → `failed`, some → `partial`,
   any review → `manual_review`, else `succeeded`) in a pass-through step after the
   foreach.
4. **Slot-based admission** (`assertBatchWithinCapacity`). The budget now counts
   reserved pipelines instead of raw active rows: standalone runs count 1 slot each,
   each active batch counts its declared `batch_concurrency` (children are excluded -
   their parallelism is already bounded through the parent). A new batch must reserve
   its clamped concurrency up front or get `429`. Per-key rate limiting applies once
   per request, so a 20-document batch costs one rate unit.
5. **Fail-fast reference validation.** Every `fixture://` reference is resolved on
   disk before any durable state is created; unresolvable references reject the whole
   request with `400` instead of burning child runs mid-batch.

## Alternatives considered

- **Direct `.foreach(ingestTaxDocumentWorkflow)`**: rejected - engine fail-fast
  semantics would require threading a "failed" marker through all eight steps'
  schemas to keep siblings alive; invasive churn on mandatory-path code for the same
  guarantee the wrapper provides locally.
- **Client-side fan-out of single POSTs**: rejected - N round trips against a cap of
  2 means most requests bounce with `429`; no single aggregate id, idempotency key,
  or status view for the submission as a whole.
- **External queue (BullMQ) for batch jobs**: still out of scope per ADR 0002; the
  foreach queue plus the durable rows give the same signal without infrastructure.
- **Unbounded batch concurrency**: rejected - worst case model pressure is
  `batch_concurrency × VISION_PAGE_CONCURRENCY` simultaneous LLM calls and the app
  pool holds 5 connections; clamping keeps both bounded and documented.

## Consequences

- One request ingests up to `MAX_BATCH_SIZE` (25) documents; wall-clock drops roughly
  by the concurrency factor while total token cost stays the same.
- `429` semantics become reservation-based; operators raise `INGESTION_CONCURRENCY`
  (env, 1-16) to admit larger batches concurrently.
- Batch parents are ordinary rows: replay via `Idempotency-Key` returns the original
  batch, crashed workers are reaped by the existing stale-run sweep.
- Children created before a crash stay recoverable individually; completed items are
  never rolled back by later failures (durability over atomicity, documented).
- Worst-case provider concurrency multiplies (documented above); golden fixtures and
  mandatory test paths remain model-free.

## Evidence / validation

- Unit tests: clamp bounds and default (`clampBatchConcurrency`), reservation math
  incl. exact-budget edge (`assertBatchWithinCapacity`), parent status derivation
  (`tests/unit/batch-status.test.ts`, `tests/unit/ingestion-limits.test.ts`).
- Integration tests: batch route happy path aggregating `succeeded` + `manual_review`
  children, oversized/unresolvable/empty-body `400`s, idempotent batch replay,
  reservation `429`, auth `401`
  (`tests/integration/api-routes.test.ts`); direct workflow run proving order
  preservation, per-item isolation when one fixture cannot resolve, terminal states on
  every child row, and deterministic parent status
  (`tests/integration/workflow-persistence.test.ts`).
