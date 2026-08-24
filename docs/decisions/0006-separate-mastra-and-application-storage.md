# 0006 - Separate Mastra and application storage

## Status
Accepted

## Context
Mastra runtime state (workflow snapshots, traces) and application tax data have different owners, lifecycles and migration paths. The brief requires isolation (`APP_DATABASE_URL` vs `MASTRA_DATABASE_URL`) and forbids application migrations from touching Mastra tables. The deployed environment currently provides one shared PostgreSQL instance for both variables.

## Decision
- Two distinct environment variables are always required, even when values coincide today.
- All application tables live in the dedicated PostgreSQL schema `app`, created exclusively by Drizzle migrations. Application code never issues unqualified DDL/DML outside `app`.
- Mastra's `PostgresStore` owns its runtime tables independently; no app migration references them.
- Upgrade path: point `MASTRA_DATABASE_URL` at a second Railway database — no code change.

Locally the same topology is exercised via docker-compose (single instance, both URLs identical).

## Alternatives considered
- Single schema for everything: violates ownership isolation.
- File-backed Mastra store locally: rejected for production parity; also blocked by deploy preflight.

## Consequences
Positive: hard ownership boundary enforced by schema; trivially splittable later.
Negative: cross-schema queries impossible by design — acceptable since no such join is needed.

## Evidence / validation
`tests/helpers/reset-db.ts` drops/recreates only `app` (+ drizzle journal); integration suites run migrations from empty state against compose PostgreSQL.
