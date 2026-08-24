# 0007 - Seeded fixture contracts with exact-row verification

## Status
Accepted

## Context
The first fixture generation hardcoded familiar DIAN-shaped numbers in three places (native PDF renderers, image prompts, expected artifacts). Production screenshots proved this was unsafe in two ways:

1. The degraded-scan prompt listed only 4 of the contract's 5 concepts, so the vision model faithfully read an incomplete table.
2. Nothing verified numbers end-to-end: golden tests replayed recorded model output without comparing it to any source of truth, so a misrendered or misread digit could pass CI indefinitely.

Image generation is also stochastic — an HTTP 200 from `gpt-image-2` says nothing about whether the digits in the image are the intended ones.

## Decision
1. **One seeded source of truth.** `scripts/fixture-data.ts` owns every digit. A Mulberry32 PRNG (seed `20260823`) with Gaussian sampling draws plausible-but-unfamiliar boundaries, bases, and rates, so models must read the document rather than echo well-known published tables. Regeneration is deterministic.
2. **Every representation is generated from the contract.** Native PDFs render `row.printed.*`; scan prompts embed a `CANONICAL FIXTURE TRANSCRIPTION` block with explicit "typeset exactly, do not interpret" instructions; `fixtures/expected/<file>.contract.json` stores the contract, its SHA-256, and the exact normalized `expectedRecords` (with COP derivations resolved). The manifest links `contractPath`, `contractHash`, `contractRecordCount`, and `pdfSha256` per fixture.
3. **Models never see expected output.** Prompts contain document content only — tests measure reading ability, not prompt parroting.
4. **Exact-row assertions at two levels.**
   - Golden replay (credential-free, mandatory in CI): after replaying recorded adapters, every persisted bracket/concept is compared field-by-field against `expectedRecords` (bounds, rates, bases, COP derivations, provenance), plus canonical summary comparison.
   - Opt-in live E2E (`RUN_LIVE_E2E=true`, `pnpm test:e2e:live`): real text/vision models run against the actual checked-in PDFs — vision on the rendered gpt-image-2 pages — and must reproduce every seeded value in the correct schema before persistence. Fixture 06 must quarantine.
5. **Bounded extraction retry.** Because vision reads are stochastic, extraction steps spend exactly one retry when a proposal fails a deterministic pre-check (`isPublishableProposal` = normalize + validate). The authoritative pipeline gates are unchanged; the retry only decides whether another attempt is worth spending. Adapter snapshots record the final attempt (`{ text, images }`) so replays stay deterministic.
6. **COP derivation is now real.** The normalizer derives `incomeLowerCop`/`incomeUpperCop`/`minBaseCop` from UVT values via the table's declared annual UVT when COP is absent, making the UVT-first model (ADR 0004) concrete. Contracts store the same derivations.

## Alternatives considered
- Real DIAN PDFs as fixtures: licensing/redistribution ambiguity; not regenerable; numbers too well-known (models may recite them).
- Prompt-only contracts: explicitly forbidden by the brief; unverifiable.
- Post-hoc OCR diff of generated images: duplicates the very extractor under test and adds no stronger guarantee than extraction-against-contract.
- Accepting `succeeded_or_manual_review` for degraded scans without value checks: hides real misreads.

## Consequences
Positive: a misrendered image, a misreading model, a prompt that drops a row, or a normalization regression now fails CI; fixture numbers are varied yet reproducible; live and replayed runs are held to the same numeric standard.
Negative: image regeneration requires a verification loop (generate → live E2E → re-record) because pixels are nondeterministic; contract changes require regenerating all fixture artifacts (`pnpm fixtures:generate:native` + scans + `record-golden`).

## Evidence / validation
- `pnpm test:golden` — 6/6 with exact contract comparison (mocked replay).
- `pnpm test:e2e:live` — 5/5 with fresh real-model calls, including the degraded scan reproducing all 10 seeded concept values.
- Live probes: `scripts/db/probe-vision-contract.ts` prints contract-vs-actual diffs per row.
- Production redeploy + remote re-ingest reproduced identical outcomes (01–05 succeeded, 06 manual_review).
