# 0003 - Confidence-routed extraction with deterministic gates

## Status
Accepted

## Context
PDFs range from clean text tables to unusable scans. LLM/vision models can propose rows but hallucinate; pure parsing fails on irregular layouts. Routing must be explainable and validation must be authoritative.

## Decision
1. A deterministic classifier picks `native | text_llm | vision_llm | manual_review` from stored profile signals (text density, printable ratio, table candidates, column consistency) with recorded thresholds and reasons.
2. Models operate only through a typed adapter emitting strict-JSON proposals with per-row verbatim evidence (schema sent explicitly in the prompt because the OpenAI-compatible gateway does not support schema-in-responseFormat; responses are parsed tolerantly and validated locally, with one repair retry).
3. Deterministic validation decides publication. Below-threshold or failing documents are quarantined (`manual_review`), never partially published.
4. **Bounded extraction retry.** Vision (and text) reads are stochastic, so each extraction step runs a deterministic pre-check (`isPublishableProposal`: normalize + validate the proposal) and spends exactly one retry when it fails. The authoritative pipeline gates are never relaxed — the pre-check only decides whether one more model call is worth spending. Adapter snapshots record the final attempt so golden replays stay deterministic.

Model selection over the `opencode-go` router: `mimo-v2.5` for cheap text normalization; vision via `deepseek-v4-flash-vision-exp` because `gpt-5.6-luna` — although vision-capable on its native endpoint — currently rejects any image part through the gateway's chat/completions path (HTTP 500, verified 2026-08 with a 1×1 px probe).

## Alternatives considered
- Always-LLM extraction: costlier, less reproducible, weaker provenance.
- LLM-as-judge routing: non-explainable; violates "no vague classifier" requirement.

## Consequences
Positive: reproducible CI (recorded adapters), auditable routing decisions, bounded model blast radius.
Negative: threshold tuning is fixture-informed; documented in `docs/fixture-matrix.md`.

## Evidence / validation
Unit tests for thresholds (`tests/unit/route-classifier.test.ts`, `tests/workflow/routing.test.ts`); live probes recorded under `scripts/db/probe-*`; golden replay proves mocked determinism with exact contract-row comparison (ADR 0007). The retry was added after a live E2E run showed a stochastic vision misread quarantining an otherwise-perfectly-readable degraded scan; `scripts/db/probe-vision-contract.ts` confirmed the same fixture extracts perfectly (score 1.0) on re-read.
