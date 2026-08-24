# Data model

## ERD

```mermaid
erDiagram
    source_documents ||--o{ ingestion_runs : "has"
    source_documents ||--o{ tax_tables : "produced"
    tax_tables ||--o{ tax_brackets : "contains"
    tax_tables ||--o{ withholding_concepts : "contains"

    source_documents {
        uuid id PK
        text filename
        text sha256 UK "unique - idempotency anchor"
        int page_count
        bigint file_size_bytes
        text storage_reference "fixture://name#shaprefix"
        text extraction_route
        numeric extraction_confidence
        jsonb metadata "profile signals + thresholds"
        timestamptz ingested_at
    }

    ingestion_runs {
        uuid id PK
        uuid document_id FK "set by profile-pdf once the document row exists"
        text mastra_trace_id "workflow runId -> Mastra trace"
        text idempotency_key "unique; client retries with the same key reuse the run"
        text run_kind "single | batch | batch_item (ADR 0009)"
        uuid batch_id FK "parent batch run for batch_item rows; null otherwise"
        int batch_concurrency "declared foreach parallelism of a batch parent"
        text status "queued|running|succeeded|partial|failed|manual_review"
        text selected_route
        numeric route_confidence
        text parser_version
        text prompt_version
        text model_name
        numeric validation_score
        int record_count "proposed"
        int accepted_count "published active rows"
        int rejected_count
        text failure_reason
        jsonb review_reasons
        jsonb step_errors
        timestamptz started_at
        timestamptz completed_at
    }

    tax_tables {
        uuid id PK
        uuid document_id FK
        text source_key "tableType:taxYear - natural key"
        text table_type
        text name
        text legal_basis
        text decree_resolucion
        int tax_year
        numeric uvt_value_cop "annual COP per UVT used for derivations"
        date effective_from
        date effective_to
        int is_active "1 = current version (partial unique)"
        uuid superseded_by
    }

    tax_brackets {
        uuid id PK
        uuid tax_table_id FK
        int range_order
        text filing_status "declarante variant when the source declares one"
        numeric income_lower_uvt
        numeric income_upper_uvt "NULL = open ended (en adelante)"
        numeric income_lower_cop "CHECK >= 0 alongside the UVT columns"
        numeric income_upper_cop
        numeric marginal_rate "decimal: 19% stored as 0.19"
        numeric base_deduction_uvt
        text formula_text
        int source_page
        text source_row
        text source_evidence "verbatim snippet"
        text raw_text
    }

    withholding_concepts {
        uuid id PK
        uuid tax_table_id FK
        text concept_name
        text concept_code
        text filer_type "declarante|no_declarante|ambos"
        numeric min_base_uvt
        numeric min_base_cop
        numeric rate "0..1 decimal"
        text legal_article
        int source_page
        text source_row
        text source_evidence
        text raw_text
    }
```

All tables live in the PostgreSQL schema `app` (ADR 0006). DB-level CHECKs mirror core invariants (status enum, filer type, non-negative UVT **and COP** bounds, rate range); ordering/contiguity/overlap/provenance/COP×UVT consistency are enforced by the domain validator before any write.

## Colombian tax-model rationale

- **UVT-first**: primary legal thresholds are UVT values; `tax_tables.uvt_value_cop` records the annual conversion factor actually used (2025 = COP 46.096, Decreto 0163 de 2024) so derived COP figures are reproducible. The normalizer performs this derivation: when a source row states UVT bounds but omits COP, `income_lower_cop`/`income_upper_cop` (and `min_base_cop`) are computed as `UVT × uvt_value_cop` and persisted alongside.
- **Effective dating & supersession**: re-ingesting a document creates a new version of each `(document_id, source_key)` and marks prior actives inactive with `superseded_by` + closed `effective_to`, preserving history for audit. The replace transaction also deactivates any active row whose `source_key` the run no longer produces, so a re-labeled tax year cannot orphan stale active versions; the transaction locks the document's active rows (`FOR UPDATE`) and retries on residual unique-index collisions so concurrent ingests of one document serialize.
- **Separation of concerns**: annual individual-income ladders (`renta_personas_naturales`), salary withholding (`retencion_salarios`), concept-based monthly withholding (`retencion_por_concepto`) and occasional-gains (`ganancias_ocasionales`) are distinct `table_type`s. Validation applies progressive-ladder rules (ordering, contiguity, no overlap, open-ended only last, mandatory rates) only to genuine ladders — chaining on the UVT column when present, otherwise on COP so COP-only ladders are covered too; flat-rate concept tables validate bounds/rates instead.
- **Provenance**: `source_page`, `source_row`, `source_evidence` (verbatim), `raw_text` on every row; document-level SHA-256 ties everything to immutable input.
- **Numeric conventions**: money as `numeric(16,2)`/`(14,2)`, rates as decimals `numeric(8,6)` (`19%` → `0.190000`), open upper bounds as SQL NULL. Ambiguous separator strings ("95.123", "0.175", "1,2,3") are rejected by normalization instead of being coerced into plausible-but-wrong numbers.

## Idempotency contract

- `source_documents.sha256` unique → same bytes map to one logical document (row is updated in place).
- Partial unique index `(document_id, source_key) WHERE is_active = 1` → at most one live version per table identity.
- Persist step runs supersede-then-insert inside one transaction; readers only ever see complete versions.
- Optional `Idempotency-Key` on POST /v1/ingestions (and /v1/ingestions/batch) is unique across runs: network retries return the original run/batch instead of starting duplicate pipelines.

## Batch runs (ADR 0009)

`POST /v1/ingestions/batch` inserts, in one transaction, a `batch` parent row plus one queued `batch_item` child per document. Children carry no idempotency keys — replay protection lives on the parent — and adopt the full single-run lifecycle once their foreach iteration starts. The parent's `batch_concurrency` records the parallelism reserved at admission; its terminal status derives from its children (`failed` when all children failed, `partial` when some did, `manual_review` when any needs review without failures, else `succeeded`).
