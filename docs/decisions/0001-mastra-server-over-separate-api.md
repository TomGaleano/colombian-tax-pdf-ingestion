# 0001 - Mastra server over a separate API service

## Status
Accepted

## Context
The take-home requires orchestration (multi-step ingestion with branching), an HTTP API, workflow persistence, and observability. A separate Express/Fastify API would duplicate routing, auth, and state management and require inter-process communication with the orchestrator.

## Decision
Use Mastra as both server and orchestrator: custom Hono routes via `registerApiRoute` for the evaluator-facing API, a typed Mastra workflow for ingestion, `PostgresStore` for runtime persistence, and Mastra observability exporters — all registered statically in `src/mastra/index.ts`.

## Alternatives considered
- Express + separate queue/worker: rejected as unnecessary infrastructure for five documents; violates the "no extra services" constraint.
- Next.js/Vercel: wrong shape (no durable workflows), explicitly excluded.

## Consequences
Positive: single deploy unit, built-in trace/workflow storage, Studio debugging, OpenAPI generation.
Negative: coupled scaling of read API and ingestion; framework lock-in mitigated by keeping domain logic in `src/domain` and infrastructure in `src/infrastructure`, both importable without Mastra.

## Evidence / validation
Integration tests exercise route handlers and the workflow in one process (`tests/integration/*`); deployment serves both from one URL.
