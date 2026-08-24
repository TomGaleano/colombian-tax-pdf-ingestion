# 0004 - Colombian UVT-first data model

## Status
Accepted

## Context
Colombian tax thresholds are legally expressed in UVT (Valor Unidad de Tributación), revalued annually; COP figures are derived. Tables also mix units in the wild (UVT ranges beside COP amounts).

## Decision
Store primary bounds in UVT; keep derived COP columns alongside; require `tax_tables.uvt_value_cop` whenever COP values exist so conversions are reproducible; normalize percentages to decimals (19% → 0.19); represent `en adelante` as SQL NULL upper bound. Keep income-ladder tables separate from concept-withholding tables, and apply progressive-ladder integrity rules only where they legally apply.

## Alternatives considered
- COP-only storage: loses legal fidelity; conversion becomes lossy.
- Single polymorphic "rows" table: weak typing, poor constraints.

## Consequences
Positive: faithful legal representation, auditable derivations, DB CHECKs mirror domain rules.
Negative: consumers must know UVT semantics; mitigated by exposing both unit columns.

## Evidence / validation
Unit tests cover normalization and conversion (`tests/unit/number-normalization.service.ts` via `tests/unit/number-normalization.test.ts`) and per-type validation (`tests/unit/tax-validation.test.ts`); integration tests assert persisted values. Since the contract-driven update (ADR 0007), the normalizer actually performs the derivation: `incomeLowerCop`/`incomeUpperCop`/`minBaseCop` are computed from UVT via the table's declared annual UVT when the source omits COP, and fixture contracts store the same derived values so every ingestion is verified against them.
