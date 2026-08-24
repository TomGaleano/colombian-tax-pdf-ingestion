# C4 Components diagram

```mermaid
C4Component
    title Component diagram - Colombian Tax PDF Ingestion Service (Mastra)

    Person(evaluator, "Evaluator", "Consumes the read API")
    Person(operator, "Operator", "Triggers ingestions with an API key")

    System_Boundary(mastra, "Mastra Platform - single process") {
        Component(routes, "Custom API routes", "Hono via registerApiRoute", "Health, tax tables, brackets, concepts, ingestion start/status, batch ingestion; Zod-validated")
        Component(middleware, "Middleware", "Hono", "Request id, error boundary, SimpleAuth for built-ins")
        Component(workflow, "ingest-tax-document workflow", "Mastra workflow", "profile > classify > branch(extract) > normalize > validate > persist > finalize")
        Component(batchworkflow, "batch-ingest-documents workflow", "Mastra workflow", ".foreach item -> ingest-tax-document, concurrency resolver + slot reservation (ADR 0009)")

        Component(profiler, "PDF profiler", "unpdf/pdf.js", "SHA-256, page text stats, table candidates, column consistency")
        Component(classifier, "Route classifier", "TS domain service", "Deterministic thresholds + rationale; no LLM")
        Component(native, "Native extractor", "TS domain service", "Row/column reconstruction from positioned items")
        Component(llmadapter, "Extraction adapter", "AI SDK v5 + opencode-go", "mimo-v2.5 structured JSON; deepseek-vision for page images")
        Component(normalizer, "Normalizer", "TS domain service", "Colombian numbers, percent to decimal, en adelante to NULL")
        Component(validator, "Tax validator", "TS domain service", "Bounds, ladder/overlap rules per table type, provenance, UVT consistency")
        Component(repos, "Repositories", "Drizzle ORM", "Upsert documents/runs; transactional supersede+insert of tables")
        Component(storage, "Mastra storage", "@mastra/pg PostgresStore", "Workflow snapshots and traces")
        Component(obs, "Observability", "@mastra/observability", "Storage exporter + platform exporter")
        Component(pdfrender, "Page renderer", "MuPDF WASM", "Renders selected pages to PNG for vision")
    }

    SystemDb(appdb, "Railway PostgreSQL (app schema)", "source_documents, ingestion_runs, tax_tables, tax_brackets, withholding_concepts")
    SystemDb(mastradb, "Railway PostgreSQL (mastra runtime)", "workflow state, traces")
    System_Ext(gateway, "OpenCode Zen gateway", "opencode-go model router")

    Rel(evaluator, routes, "GET /v1/... ")
    Rel(operator, routes, "POST /v1/ingestions or /v1/ingestions/batch, X-API-Key")
    Rel(routes, workflow, "createRun + fire-and-forget start (202)")
    Rel(routes, batchworkflow, "createBatchRunWithItems + fire-and-forget foreach run (202)")
    Rel(batchworkflow, workflow, "one createRun + start per item, concurrency-bounded")
    Rel(workflow, profiler, "profiles fixture bytes")
    Rel(workflow, classifier, "decides route")
    Rel(workflow, native, "native route")
    Rel(workflow, llmadapter, "text_llm / vision_llm routes")
    Rel(llmadapter, pdfrender, "page PNGs")
    Rel(llmadapter, gateway, "chat/completions")
    Rel(workflow, normalizer, "")
    Rel(workflow, validator, "")
    Rel(workflow, repos, "persist only if publishable")
    Rel(repos, appdb, "SQL in app schema only")
    Rel(workflow, storage, "snapshots/traces")
    Rel(storage, mastradb, "")
    Rel(obs, mastradb, "")
```

Notes

- One process by design (ADR 0002). The workflow is the only orchestrator; no queue.
- The classifier never calls a model (ADR 0003); models see strict JSON contracts but cannot bypass `validator` (ADR 0003/0004).
- Application SQL lives exclusively in the `app` schema; Mastra-owned tables are untouched by migrations (ADR 0006).
