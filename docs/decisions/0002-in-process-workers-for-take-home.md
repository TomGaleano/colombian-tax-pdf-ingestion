# 0002 - In-process workers for the take-home

## Status
Accepted

## Context
Ingestion is asynchronous relative to HTTP (202 contract). Distributed workers, Redis Streams or queues would add moving parts unjustified by the volume (five documents, evaluator-driven).

## Decision
Run ingestion inside the same Mastra server process. `POST /v1/ingestions` creates a durable `ingestion_runs` row, starts the workflow fire-and-forget, and returns immediately. Status is polled from PostgreSQL, never from memory.

## Alternatives considered
- Redis/BullMQ queue: overkill; adds infra the brief excludes.
- Await-completion endpoint: violates the fast-202 requirement.

## Consequences
Positive: minimal topology; crash-safety comes from durable rows plus Mastra workflow snapshots; upgrade path to workers is additive (swap `run.start` for enqueue).
Negative: ingestion shares CPU with the API; acceptable at this scale. In-process admission control (queue-depth cap, per-key rate limit, LLM timeouts, recovery sweep) bounds that sharing — see ADR 0008.

## Evidence / validation
Live verification: POST returns 202 in <100 ms while extraction completes seconds later; status endpoint reports progress from the database.
