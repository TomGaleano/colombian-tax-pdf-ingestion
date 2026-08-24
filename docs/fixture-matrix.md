# Fixture matrix

The repository ships six PDFs that *prove* routing and quality gates instead of claiming generic PDF support. All are synthetic. Every digit comes from a **seeded fixture contract** (`scripts/fixture-data.ts`, seed `20260823`): a Gaussian sampler draws plausible-but-unfamiliar boundaries, bases, and rates, so models must actually read the document instead of echoing well-known published tables.

| File | Route (classifier) | Final outcome | Purpose |
|---|---|---|---|
| `01-native-clean.pdf` | `native` | `succeeded` (7 brackets) | Selectable text + perfectly aligned grid |
| `02-native-messy.pdf` | `text_llm` | `succeeded` (10 concept rows) | Selectable text, merged/multiline cells, jittered columns |
| `03-text-extractable-irregular.pdf` | `text_llm` | `succeeded` | Mixed UVT/COP units, Colombian number formats, footnotes |
| `04-image-scan-clean.pdf` | `vision_llm` | `succeeded` | Image-only, photorealistic clean scan (OpenAI gpt-image-2) |
| `05-image-scan-degraded.pdf` | `vision_llm` | `succeeded` or `manual_review` (threshold) | Skew 3°, shadow, blur, low contrast |
| `06-unusable.pdf` | `vision_llm` | `manual_review`, accepted=0 | 15° rotation, crop, heavy blur/noise |

Machine-readable contract: [`fixtures/manifests/fixture-manifest.json`](../fixtures/manifests/fixture-manifest.json) — each entry now carries `contractPath`, `contractHash`, `contractRecordCount`, and `pdfSha256`.

## Contract-driven generation

`scripts/fixture-data.ts` is the single authoring source. From it we generate:

1. **Native PDFs 01–03** (pdf-lib, true text layer) — every cell rendered from `row.printed.*`; 02/03 keep index-derived x-jitter so the profiler's column-consistency signal forces `text_llm`.
2. **Scan prompts 04–06** — the prompt embeds a `CANONICAL FIXTURE TRANSCRIPTION` block built from the same contract and instructs the model to typeset those exact digits before applying photographic degradation. The model never sees expected extraction output — only the document content.
3. **Expected artifacts** — `fixtures/expected/<file>.contract.json` stores the contract, its hash, and the exact normalized records (`expectedRecords`) the pipeline must reproduce, with COP derivations already resolved.

Scans have two interchangeable producers: the deterministic MuPDF+pngjs degradation fallback (checked in, reproducible without keys) and the photorealistic OpenAI `gpt-image-2` variant (`OPENAI_API_KEY=… pnpm fixtures:generate`). Fixture 06 deliberately receives no canonical transcription block — it must be unreadable, and its contract exists only so the test can assert nothing was published.

## Golden assertions

- `fixtures/expected/<file>.result.json` — canonical workflow result (route, status, counts, validation score).
- `fixtures/expected/<file>.adapter.json` — `{ text, images }`: the recorded final live-model proposal per method; CI replays it through a mocked adapter so **no provider credentials are needed**.
- `fixtures/expected/<file>.contract.json` — seeded source of truth + `expectedRecords`.
- `tests/golden/golden-replay.test.ts` runs every fixture through the in-process workflow against a fresh database and asserts, **per fixture**: manifest route, terminal status, canonical summary, AND that every persisted bracket/concept equals the contract's expected records exactly (bounds, rates, bases, COP derivations, provenance). A model that misreports any digit — or an image generator that typesets wrong numbers — fails the suite.
- Live re-verification is opt-in: `RUN_LIVE_GOLDEN=true pnpm exec tsx --env-file=.env scripts/db/record-golden.ts` re-records snapshots against real models.

## Live end-to-end contract verification

`pnpm test:e2e:live` (`RUN_LIVE_E2E=true`, requires `OPENCODE_API_KEY`) runs the real extraction models against the actual checked-in PDFs — text extraction for 02/03, vision on the rendered gpt-image-2 pages for 04/05 — and asserts every seeded number is reported back in the correct schema and persisted exactly. Fixture 06 must quarantine. This closes the loop: prompt → image → vision → normalize → validate → persist → contract.

## Routing evidence

Observed profiler signals for each fixture are encoded in `tests/workflow/routing.test.ts`, which asserts classifier output equals the manifest route — including that 02/03 fail naive parsing while 01 does not.
