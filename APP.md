# Colombian Tax PDF Ingestion Service

## Purpose

Build and deploy a TypeScript service that ingests Colombian tax-table PDFs, extracts normalized tax records, stores validated results in PostgreSQL, and exposes a read API.

This is an AI-engineering take-home. The implementation must prioritize correctness, traceability, reproducibility, and a reviewer-friendly repository over unnecessary infrastructure. The deliverables are:

1. A deployed service URL.
2. A README with setup, use, architecture, and test instructions.
3. A Mermaid C4 Components diagram.
4. Five representative PDF fixtures and an ingestion pipeline.
5. Tax records persisted in PostgreSQL and available from GET endpoints.

## Non-negotiable design principles

- Use **Mastra as the orchestration and HTTP-server framework**. Do not add Next.js, Express, Fastify, Vercel, or AWS for this take-home.
- Deploy the Mastra service to Mastra Platform using `mastra deploy`.
- Use Railway-hosted PostgreSQL for durable storage.
- Prefer deterministic extraction and validation. LLMs and vision models may propose records, but deterministic code decides whether those records may be stored.
- Treat source provenance as first-class data. Every persisted extracted record must be traceable to the source document and page.
- Design ingestion as idempotent. Reprocessing the same document must not create duplicate active tax rows.
- Do not silently persist uncertain data. Route insufficient-confidence documents to `manual_review` / quarantine.
- Keep model-provider credentials out of Git. The fixture generator is development-only and must not be required to run the API or tests.

## Scope and deployment topology

```mermaid
flowchart LR
    Consumer[Evaluator / API Consumer] -->|HTTPS GET| Mastra[Mastra Platform Server]
    Operator[Operator] -->|Protected POST ingestion| Mastra

    subgraph Mastra[Mastra Platform]
      Routes[Custom Hono API routes]
      Workflow[Mastra ingestion workflow]
      Routes --> Workflow
    end

    Mastra --> AppDb[(Railway PostgreSQL: application data)]
    Mastra --> RuntimeDb[(Railway PostgreSQL: Mastra runtime storage)]
    Mastra -.-> Observability[Mastra traces / logs / metrics]
```

### Runtime decision

Run the API and ingestion workflow **in one Mastra server process** for the take-home. This minimizes moving parts and is appropriate for five documents and evaluator-driven ingestion.

Do not configure distributed workers, Redis Streams, or a queue unless a concrete requirement proves that ingestion volume or duration needs independent scaling. Document the upgrade path in an ADR instead.

## Technology choices

| Concern | Choice |
|---|---|
| Language | TypeScript, strict mode |
| Framework / server / orchestration | Mastra |
| Deployment | Mastra Platform |
| Application data | Railway PostgreSQL |
| Mastra state, traces, workflow persistence | Separate Railway PostgreSQL database or isolated database namespace |
| Database access and migrations | Drizzle ORM preferred; Prisma is acceptable if consistently used |
| Input schema validation | Zod |
| Native PDF path | A mature Node-compatible PDF text/table extraction library |
| Image PDF path | Render pages to images, then use a vision-capable model |
| Text normalization path | Low-cost structured-output LLM |
| Fixture image generation | Google Gemini image generation / Nano Banana, development only |
| Testing | Vitest or Jest; use a real PostgreSQL integration target where practical |

## Required repository layout

Create this structure. Avoid a monorepo unless a real separately deployed application is added later.

```text
.
├── src/
│   ├── mastra/
│   │   ├── index.ts
│   │   ├── storage.ts
│   │   ├── workflows/
│   │   │   ├── ingest-tax-document.workflow.ts
│   │   │   └── steps/
│   │   │       ├── profile-pdf.step.ts
│   │   │       ├── classify-route.step.ts
│   │   │       ├── extract-native.step.ts
│   │   │       ├── normalize-text-llm.step.ts
│   │   │       ├── extract-vision-llm.step.ts
│   │   │       ├── normalize-tax-records.step.ts
│   │   │       ├── validate-tax-records.step.ts
│   │   │       ├── persist-tax-records.step.ts
│   │   │       └── finalize-ingestion.step.ts
│   │   ├── tools/
│   │   │   ├── pdf-profile.tool.ts
│   │   │   ├── pdf-native-extraction.tool.ts
│   │   │   ├── pdf-render.tool.ts
│   │   │   ├── structured-extraction.tool.ts
│   │   │   └── colombian-tax-validation.tool.ts
│   │   ├── routes/
│   │   │   ├── health.route.ts
│   │   │   ├── tax-tables.route.ts
│   │   │   ├── tax-brackets.route.ts
│   │   │   ├── withholding-concepts.route.ts
│   │   │   └── ingestion.route.ts
│   │   └── middleware/
│   │       ├── api-key.middleware.ts
│   │       ├── request-id.middleware.ts
│   │       └── error-handler.middleware.ts
│   ├── domain/
│   │   ├── entities/
│   │   ├── schemas/
│   │   ├── services/
│   │   └── constants/
│   ├── infrastructure/
│   │   ├── database/
│   │   │   ├── app-db.ts
│   │   │   ├── schema/
│   │   │   ├── repositories/
│   │   │   └── migrations/
│   │   ├── pdf/
│   │   └── llm/
│   └── config/
│       ├── env.ts
│       └── observability.ts
├── scripts/
│   ├── generate-fixtures.ts
│   ├── ingest-fixtures.ts
│   ├── verify-golden-fixtures.ts
│   └── export-openapi.ts
├── fixtures/
│   ├── pdf/
│   ├── expected/
│   └── manifests/
├── tests/
│   ├── unit/
│   ├── workflow/
│   ├── integration/
│   └── golden/
├── docs/
│   ├── c4-components.md
│   ├── data-model.md
│   ├── ingestion-pipeline.md
│   ├── api-contract.md
│   ├── fixture-matrix.md
│   ├── decisions/
│   └── evaluation/
├── .github/workflows/
├── .env.example
├── .mastra-project.json
├── AGENTS.md
├── README.md
├── package.json
├── tsconfig.json
└── drizzle.config.ts
```

## Mastra implementation rules

### Mastra entry point

`src/mastra/index.ts` is the composition root. It must directly register:

- Mastra storage.
- The ingestion workflow.
- Custom API routes.
- Server configuration.
- Optional observability configuration.

Keep it short. Do not place PDF parsing, Colombian tax calculations, SQL queries, or LLM prompts in this file.

Mastra configuration passed to `new Mastra()` must use direct, statically visible properties. Do not hide `server`, `storage`, `bundler`, or `deployer` behind object spreads or opaque factory methods that prevent build-time analysis.

Illustrative shape only; use the installed Mastra version's current API:

```ts
export const mastra = new Mastra({
  storage: mastraStorage,
  workflows: { ingestTaxDocumentWorkflow },
  server: {
    apiRoutes: [
      healthRoute,
      listTaxTablesRoute,
      listTaxBracketsRoute,
      listWithholdingConceptsRoute,
      createIngestionRoute,
      getIngestionRoute,
    ],
    build: {
      openAPIDocs: true,
      swaggerUI: true,
    },
  },
});
```

### Use workflows, not chat agents

This is a bounded ingestion pipeline, not a conversational task. Use a typed Mastra workflow with explicit steps and branch decisions.

Use LLM/model calls inside dedicated extraction or normalization steps. An agent is optional and should not be introduced merely because Mastra supports agents.

### API boundaries

Use Mastra custom API routes for evaluator-facing API endpoints. Use Zod schemas for all path, query, request-body, and response validation.

Required endpoints:

```text
GET  /health
GET  /v1/tax-tables
GET  /v1/tax-tables/:tableId
GET  /v1/tax-tables/:tableId/brackets
GET  /v1/withholding-concepts
POST /v1/ingestions
GET  /v1/ingestions/:ingestionId
```

Suggested access policy:

- `GET /health`: public.
- Public GET tax endpoints: allowed for a take-home unless requirements call for auth.
- `POST /v1/ingestions` and ingestion-status routes: API-key protected.
- Mastra built-in workflow endpoints: protected in deployed environments.
- Swagger/OpenAPI: enabled if helpful for the evaluator; do not reveal secrets or internal-only endpoints in examples.

`POST /v1/ingestions` must return quickly with `202 Accepted` and an `ingestionId`; it must not wait for the entire extraction pipeline before responding.

## Ingestion workflow

### Required routes

The classifier must route each document into one of four paths:

| Route | Meaning | Processing |
|---|---|---|
| `native` | Text layer and table structure are reliable | Deterministic native extraction and parser |
| `text_llm` | Text is extractable, but layout/labels are structurally irregular | Native text extraction, followed by a low-cost LLM that emits strict structured JSON |
| `vision_llm` | No sufficiently usable text layer, or native extraction quality is too low | Render page images and use a vision-capable model to emit strict structured JSON |
| `manual_review` | Confidence or validations remain insufficient | Store evidence and failure reason; do not publish tax records |

### Step responsibilities

1. **Profile PDF**
   - Compute SHA-256.
   - Capture page count, file size, text-layer availability, extracted text size by page, printable-character ratio, image coverage, table candidates, and errors.
   - Store `source_document` metadata before attempting final extraction.

2. **Classify route**
   - Use deterministic metrics first.
   - Record selected route, confidence score, thresholds, and rationale.
   - Never use an LLM classifier if deterministic document signals are sufficient.

3. **Extract**
   - Native route: extract text/tables without model use.
   - Text LLM route: send extracted source text and a strict JSON schema to a lower-cost text model.
   - Vision route: render only needed pages where possible and send page images plus a strict JSON schema to a vision model.

4. **Normalize**
   - Convert Colombian numeric formatting, including `1.700,00`.
   - Convert `%` values to a single internal decimal convention: `19%` becomes `0.19`.
   - Normalize open-ended upper bounds such as `en adelante` to `NULL`.
   - Preserve raw text and exact source evidence.

5. **Validate and reconcile**
   - Run deterministic domain validation.
   - Reconcile extracted row counts with source-table expectations when possible.
   - Reject or quarantine invalid results.

6. **Persist**
   - Create an ingestion run record.
   - Upsert only validated tax records.
   - Mark previous records superseded only through an explicit and tested policy.

7. **Finalize**
   - Mark status `succeeded`, `partial`, `failed`, or `manual_review`.
   - Store counters, confidence, model/provider information if applicable, and failure reasons.

### Minimum profile signals

The routing decision must be explainable using stored signals, for example:

```ts
type DocumentProfile = {
  documentId: string;
  sha256: string;
  pageCount: number;
  hasTextLayer: boolean;
  extractedTextChars: number;
  printableTextRatio: number;
  tableCandidates: number;
  nativeParseConfidence: number;
  requiresOcr: boolean;
  route: "native" | "text_llm" | "vision_llm" | "manual_review";
  reasons: string[];
};
```

Do not write a vague classifier that returns only `"good"`, `"bad"`, or a prose explanation.

## Colombian tax domain model

### Modeling rules

- Model primary legal thresholds in **UVT**.
- Store the annual COP UVT value used for each table so derived COP values are reproducible.
- Include the taxable year and effective date range.
- Capture legal basis, including the Estatuto Tributario article and relevant decree/resolution, exactly as stated in the source when available.
- Keep annual individual-income brackets separate from monthly salary withholding and concept-based withholding.
- Preserve table/document/page provenance for every extracted row.

### Required supported table types

```text
renta_personas_naturales
retencion_salarios
retencion_por_concepto
ganancias_ocasionales
otro
```

### Suggested persistent entities

```text
source_documents
- id
- filename
- sha256 (unique)
- page_count
- storage_reference
- extraction_route
- extraction_confidence
- metadata
- ingested_at

ingestion_runs
- id
- document_id
- mastra_trace_id
- status
- selected_route
- parser_version
- prompt_version
- model_name
- validation_score
- failure_reason
- started_at
- completed_at

tax_tables
- id
- document_id
- table_type
- legal_basis
- decree_resolucion
- tax_year
- uvt_value_cop
- effective_from
- effective_to
- superseded_by

tax_brackets
- id
- tax_table_id
- range_order
- income_lower_uvt
- income_upper_uvt (NULL means open-ended)
- income_lower_cop
- income_upper_cop
- marginal_rate
- base_deduction_uvt
- formula_text
- source_page
- source_row
- source_evidence
- raw_text

withholding_concepts
- id
- tax_table_id
- concept_name
- concept_code
- filer_type (declarante | no_declarante | ambos)
- min_base_uvt
- min_base_cop
- rate
- legal_article
- source_page
- source_row
- source_evidence
- raw_text
```

### Domain validations

At minimum enforce:

- Non-negative UVT and COP bounds.
- `lower <= upper`, unless `upper` is null.
- Rates between 0 and 1.
- Brackets ordered by `range_order`.
- No overlapping brackets for a table.
- Required year, table type, and legal basis.
- A declared UVT conversion value when COP values are derived.
- Unique source-document hash.
- Natural-key uniqueness for brackets to make ingestion idempotent.
- Source document and page provenance for every stored record.

Do not allow a model to bypass these checks.

## Database isolation

Use separate environment variables:

```bash
APP_DATABASE_URL=
MASTRA_DATABASE_URL=
```

- `APP_DATABASE_URL` is for application-owned tax records, migrations, and repositories.
- `MASTRA_DATABASE_URL` is for Mastra runtime persistence such as workflow state and observability storage.

Prefer separate Railway databases. If a single Railway PostgreSQL instance is used, isolate ownership clearly with separate databases or carefully managed schemas and migration paths. Never allow application migrations to alter Mastra-owned tables.

Use a PostgreSQL-backed Mastra storage adapter in deployed environments. Do not use a file-backed local database for production because the deployment filesystem is ephemeral.

## PDF fixture strategy

The repository must include a fixture matrix that proves routing and quality controls rather than merely claiming support for unknown PDFs.

| Filename | Expected route | Purpose |
|---|---|---|
| `01-native-clean.pdf` | `native` | Selectable text and consistent table structure |
| `02-native-messy.pdf` | `text_llm` | Selectable text, merged/multiline cells, inconsistent spacing |
| `03-text-extractable-irregular.pdf` | `text_llm` | Mixed UVT/COP units, Colombian number formats, footnotes |
| `04-image-scan-clean.pdf` | `vision_llm` | Image-only PDF, crisp and readable |
| `05-image-scan-degraded.pdf` | `vision_llm` or `manual_review` based on threshold | Skew, blur, shadows, compression, folds, or low contrast |
| `06-unusable.pdf` | `manual_review` | Cropped, severely blurred, rotated, or incomplete evidence |

### Fixture generation rules

- Generate `01` through `03` programmatically as native PDFs. These must contain a true text layer.
- Generate image-based scan fixtures from realistic synthetic images, then wrap images into PDFs.
- A Gemini / Nano Banana generator may be used only through `scripts/generate-fixtures.ts` and only when `GEMINI_API_KEY` is available.
- Check in the final fixtures and expected JSON outputs so the reviewer does not need model-provider credentials.
- Do not use a prompt alone as a fixture contract. Add each fixture to `fixtures/manifests/fixture-manifest.json` with expected route, expected outcome, and expected record count/range.

## LLM and vision extraction rules

### Structured output contract

All model paths must return a typed JSON proposal, not prose. Each extracted record must include source evidence.

```ts
type ExtractedTaxRecord = {
  tableType: string;
  taxYear: number | null;
  jurisdiction: "CO";
  filingStatus: string | null;
  incomeLowerUvt: string | null;
  incomeUpperUvt: string | null;
  incomeLowerCop: string | null;
  incomeUpperCop: string | null;
  marginalRate: string | null;
  formulaText: string | null;
  sourcePage: number;
  sourceEvidence: string;
};
```

The exact implementation may use a more tailored discriminated union for bracket versus concept-withholding records. Preserve the following invariants:

- Every model-generated value is validated by Zod and domain code.
- Every extracted row must carry `sourcePage` and `sourceEvidence`.
- Record prompt and parser version in the ingestion run.
- Never put legal rules only in prompt text; validation code is authoritative.
- Never mutate source-derived raw evidence after storage.

### Cost and reliability policy

1. Try deterministic/native extraction first.
2. Use the smallest adequate model for text normalization.
3. Use vision only when native extraction is insufficient.
4. Stop and quarantine if validation cannot establish sufficient confidence.
5. Record route, provider/model, prompt version, token/cost metadata if available, and validation outcome.

## API contract

### Required GET behavior

```http
GET /v1/tax-tables?table_type=retencion_por_concepto&tax_year=2026
GET /v1/tax-tables/:tableId
GET /v1/tax-tables/:tableId/brackets
GET /v1/withholding-concepts?concept_name=honorarios&filer_type=declarante&tax_year=2026
```

All list endpoints must have:

- Validated query parameters.
- Stable sorting.
- Pagination with a bounded `page_size`.
- Empty `data` arrays for valid queries with no records.
- `400` for invalid filter values.
- Source provenance in returned tax records or an explicit detail endpoint that returns it.

Example response shape:

```json
{
  "data": [
    {
      "id": "uuid",
      "tableType": "retencion_por_concepto",
      "taxYear": 2026,
      "conceptName": "Honorarios y comisiones",
      "filerType": "declarante",
      "minimumBaseUvt": 0,
      "rate": 0.1,
      "legalBasis": "...",
      "source": {
        "documentId": "uuid",
        "page": 1,
        "evidence": "..."
      }
    }
  ],
  "pagination": {
    "page": 1,
    "pageSize": 50,
    "total": 1
  }
}
```

### Ingestion behavior

```http
POST /v1/ingestions
Content-Type: application/json
X-API-Key: <protected>

{
  "documentReference": "fixture://01-native-clean.pdf"
}
```

Return:

```json
{
  "ingestionId": "uuid",
  "status": "accepted"
}
```

`GET /v1/ingestions/:ingestionId` must expose status, chosen route, document hash, record counts, validation summary, and safe error/review reasons. It must never return secret prompt data or provider credentials.

### Implemented extension: parallel batch ingestion (ADR 0009)

Beyond the brief, the service also exposes `POST /v1/ingestions/batch` (up to 25 fixture references through one `foreach` workflow that invokes the single-document pipeline per item, with client-tunable concurrency clamped to the global pipeline budget) and `GET /v1/ingestions/batches/:batchId` (aggregate parent status plus per-document children). Rationale and alternatives: `docs/decisions/0009-parallel-batch-ingestion.md`.

## Observability

Mastra trace views are useful evidence but are not the authoritative application database.

Every workflow step must include useful metadata where supported:

```text
ingestion_id
document_id
document_sha256
route
route_confidence
page_count
record_count
validation_score
parser_version
prompt_version
model_name
```

The `ingestion_runs.mastra_trace_id` column must link the durable application record to Mastra observability.

## Tests and acceptance criteria

### Required test layers

1. **Unit tests**
   - Colombian number and percentage normalization.
   - UVT-to-COP conversion.
   - Bracket ordering and overlap detection.
   - Concept-withholding validation.
   - Route-decision thresholds.

2. **Workflow tests**
   - Each routing path is exercised with adapters mocked where appropriate.
   - A validation failure ends in `manual_review` and never persistence of active tax records.

3. **Integration tests**
   - Run migrations against PostgreSQL.
   - Persist an ingestion result.
   - Query through the custom GET API routes.
   - Verify repeated ingestion is idempotent.

4. **Golden tests**
   - Every fixture PDF maps to a checked-in expected JSON/result status.
   - A regression in extraction, normalization, or validation must fail CI.

### Completion definition

The project is not complete until:

- All fixtures have expected route/outcome manifests.
- All tests pass locally and in CI.
- The OpenAPI contract is generated and checked for endpoint drift.
- PostgreSQL migrations run from an empty database.
- A live Mastra deployment is reachable.
- The deployed GET endpoint returns persisted data.
- At least one traceable ingestion run can be demonstrated.
- README and evaluation documentation accurately reflect what was tested.

## Documentation requirements

### README

The root README must cover:

1. Problem statement and scope.
2. Architecture diagram and short rationale.
3. Local prerequisites and environment variables.
4. Setup, migration, fixture-ingestion, test, and deploy commands.
5. API endpoint examples.
6. Hosted service URL and API documentation URL.
7. Fixture matrix and expected ingestion outcomes.
8. Known limitations and future improvements.

### Required docs

- `docs/c4-components.md`: Mermaid C4 Component diagram.
- `docs/data-model.md`: ERD/schema and Colombian tax-model rationale.
- `docs/ingestion-pipeline.md`: route classifier, workflow, validation gates, and quarantine behavior.
- `docs/api-contract.md`: endpoints, filters, example responses, errors, and auth policy.
- `docs/fixture-matrix.md`: PDF fixtures, generation approach, expected route, and golden assertions.

### Architecture Decision Records

Create an ADR when each decision is made, not retroactively. At minimum create:

- `0001-mastra-server-over-separate-api.md`
- `0002-in-process-workers-for-take-home.md`
- `0003-confidence-routed-extraction.md`
- `0004-colombian-uvt-first-model.md`
- `0005-synthetic-pdf-fixtures.md`
- `0006-separate-mastra-and-application-storage.md`

Use this ADR structure:

```md
# Title

## Status
Accepted | Superseded | Proposed

## Context

## Decision

## Alternatives considered

## Consequences

## Evidence / validation
```

## Self-evaluation requirements

Maintain these files continuously:

- `docs/evaluation/rubric-mapping.md`
- `docs/evaluation/self-assessment.md`
- `docs/evaluation/evaluator-walkthrough.md`

### Rubric mapping

Map every take-home requirement to the exact file, test, route, or deployment artifact that proves it.

| Requirement | Evidence | Status | Confidence |
|---|---|---|---|
| Deployed URL | README + Mastra deployment | ... | ... |
| Store parsed records | migration + repository + integration test | ... | ... |
| GET endpoint | route + API test | ... | ... |
| C4 diagram | docs/c4-components.md | ... | ... |
| Unknown PDF handling | fixture matrix + golden tests | ... | ... |

### Self-assessment

After each major milestone, record:

- What was implemented.
- Tests actually run and their outcome.
- Trade-offs accepted.
- Known limitations.
- Unverified assumptions.
- A confidence level with justification.

Do not claim a feature works merely because code exists. State whether it was unit tested, integration tested, tested against a real fixture, or deployed and verified.

### Evaluator walkthrough

Keep this short and operational. It must tell a reviewer:

1. Deployed service URL.
2. API/OpenAPI URL.
3. How to start the application locally.
4. How to run migrations.
5. How to trigger fixture ingestion.
6. How to call the GET endpoint.
7. How to inspect the associated workflow trace.
8. Which limitations are intentional take-home scope boundaries.

## Agent operating rules

When implementing or changing this repository:

1. Read this file, `AGENTS.md`, and relevant ADRs before coding.
2. Use the installed Mastra version's documentation and APIs; do not invent package names or configuration fields.
3. Keep framework-specific wiring in `src/mastra`, business rules in `src/domain`, and integrations in `src/infrastructure`.
4. Add tests in the same change as functional code.
5. Update documentation and ADRs in the same change as architectural decisions.
6. Preserve backward-compatible API behavior unless an ADR explicitly approves a breaking change.
7. Do not commit `.env` files, credentials, private source PDFs, or model-provider outputs that contain sensitive information.
8. Do not silently downgrade validation to make a fixture pass.
9. Do not make a model call part of a mandatory local test path; use checked-in fixtures, golden results, mocks, or explicit opt-in integration tests.
10. Run formatting, linting, type checks, unit tests, integration tests, and golden tests before declaring a task complete.

## Environment template

```bash
# Application-owned tax data in Railway
APP_DATABASE_URL=

# Mastra workflow/runtime/trace storage in Railway
MASTRA_DATABASE_URL=

# Protected ingestion endpoint
INGESTION_API_KEY=

# LLM / vision provider(s), only if running fallback paths
GOOGLE_GENERATIVE_AI_API_KEY=

# Development-only synthetic fixture generation
GEMINI_API_KEY=

# Mastra Platform deployment/authentication
MASTRA_API_TOKEN=
MASTRA_PROJECT_ID=
```

`GEMINI_API_KEY` is optional and development-only. A reviewer must be able to build, test, and inspect the application without it.

## Suggested implementation order

1. Initialize the TypeScript/Mastra project and configure strict lint/typechecking.
2. Add environment parsing and Railway PostgreSQL connectivity.
3. Create application schema and migrations.
4. Define domain entities, Zod schemas, and deterministic tax validators.
5. Implement read-only GET endpoints against seeded test data.
6. Add health endpoint, OpenAPI, error handling, and protected ingestion route.
7. Implement PDF profiling and native route using `01-native-clean.pdf`.
8. Implement persistence, idempotency, ingestion status, and traces.
9. Add the text-LLM fallback behind a typed adapter and mocked tests.
10. Add the vision fallback behind a typed adapter and mocked tests.
11. Add degraded/unusable fixtures and quarantine behavior.
12. Add golden tests and CI.
13. Create documentation, ADRs, evaluator walkthrough, and C4 diagram.
14. Deploy to Mastra Platform, configure Railway secrets, run a live verification, and add the URL to README.

## Explicit non-goals

Unless requirements change, do not build:

- A consumer frontend.
- A chat UI or conversational tax adviser.
- Tax calculation for an individual taxpayer from personal financial data.
- Authentication/identity management beyond an evaluator-appropriate ingestion API key.
- A distributed worker fleet, Redis queue, or microservice architecture.
- A production-grade human review dashboard.
- Automatic legal updates from DIAN websites.

Document these as scope boundaries, not missing work.
