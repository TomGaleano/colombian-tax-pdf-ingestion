# 0005 - Synthetic PDF fixtures

## Status
Accepted

## Context
The pipeline must prove behavior on known inputs: clean native tables, irregular layouts, image scans, and unusable documents. Real DIAN PDFs are unsuitable as committed fixtures (unclear redistribution terms) and cannot be regenerated deterministically.

## Decision
Generate all fixtures synthetically and commit them:
1. Native PDFs (01–03) via pdf-lib with a true text layer; 02/03 include deterministic per-row x-jitter and multiline cells so the classifier's column-consistency signal demotes them to `text_llm`.
2. Scan PDFs (04–06) via a deterministic producer (MuPDF WASM rasterization + pngjs pixel degradation: rotation, blur, contrast, seeded noise, shadows, crop). An OpenAI gpt-image-2 image-generation path (`scripts/generate-scan-fixtures.ts`) replaces them with photorealistic scans when `OPENAI_API_KEY` is available — same filenames, same manifest contract.
3. Every fixture is declared in `fixtures/manifests/fixture-manifest.json` (expected route, outcome, record-count range, contract hash, PDF hash); expected canonical results and recorded live-model proposals are checked in so CI needs no provider credentials.
4. All numbers come from the seeded fixture contracts described in [ADR 0007](0007-seeded-fixture-contracts.md) — this ADR covers the *producers*; ADR 0007 covers the *data* and its verification.

## Alternatives considered
- Committing real government PDFs: licensing/redistribution ambiguity; non-reproducible.
- Prompt-only fixture contracts: explicitly forbidden by the brief.

## Consequences
Positive: reproducible builds/tests, provable routing matrix, no external dependency in CI.
Negative: synthetic artifacts are not photorealistic by default (mitigated by the optional OpenAI gpt-image-2 producer).

## Evidence / validation
`pnpm test:golden` replays all six fixtures deterministically and compares persisted rows against the seeded contracts; `pnpm test:e2e:live` verified real mimo/vision outputs reproduce every seeded value from the photorealistic gpt-image-2 scans (5/5). See ADR 0007 for the numeric verification design.
