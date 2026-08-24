import { and, count, eq, inArray, lt, sql } from 'drizzle-orm';
import type { AppDatabase } from '../app-db.js';
import { ingestionRuns, sourceDocuments, type RunStatus } from '../schema/index.js';

export interface FinalizeRunPatch {
  status: RunStatus;
  selectedRoute?: string | null;
  routeConfidence?: string | null;
  parserVersion?: string | null;
  promptVersion?: string | null;
  modelName?: string | null;
  validationScore?: string | null;
  recordCount?: number;
  acceptedCount?: number;
  rejectedCount?: number;
  failureReason?: string | null;
  reviewReasons?: string[] | null;
  stepErrors?: Record<string, string> | null;
}

export interface CreateRunInput {
  documentId?: string | null;
  idempotencyKey?: string | null;
}

export async function createIngestionRun(db: AppDatabase, input: CreateRunInput = {}) {
  const [row] = await db
    .insert(ingestionRuns)
    .values({ documentId: input.documentId ?? null, idempotencyKey: input.idempotencyKey ?? null })
    .returning();
  return row!;
}

export async function markRunRunning(db: AppDatabase, runId: string) {
  await db.update(ingestionRuns).set({ status: 'running' }).where(eq(ingestionRuns.id, runId));
}

export async function attachIngestionDocumentId(db: AppDatabase, runId: string, documentId: string) {
  await db.update(ingestionRuns).set({ documentId }).where(eq(ingestionRuns.id, runId));
}

export async function attachMastraRunId(db: AppDatabase, runId: string, mastraRunId: string) {
  await db.update(ingestionRuns).set({ mastraRunId }).where(eq(ingestionRuns.id, runId));
}

/**
 * Look up a prior run with the same client idempotency key.
 */
export async function findIngestionRunByIdempotencyKey(
  db: AppDatabase,
  key: string,
): Promise<(typeof ingestionRuns.$inferSelect) | null> {
  const [row] = await db.select().from(ingestionRuns).where(eq(ingestionRuns.idempotencyKey, key));
  return row ?? null;
}

export async function finalizeIngestionRun(db: AppDatabase, runId: string, patch: FinalizeRunPatch) {
  const [row] = await db
    .update(ingestionRuns)
    .set({ ...patch, completedAt: new Date() })
    .where(eq(ingestionRuns.id, runId))
    .returning();
  return row!;
}

export async function getIngestionRunWithDocument(db: AppDatabase, runId: string) {
  const [row] = await db
    .select({ run: ingestionRuns, document: sourceDocuments })
    .from(ingestionRuns)
    .leftJoin(sourceDocuments, eq(ingestionRuns.documentId, sourceDocuments.id))
    .where(eq(ingestionRuns.id, runId));
  return row ?? null;
}

/**
 * Number of pipelines currently queued or running. Used by POST /v1/ingestions
 * to enforce the in-process concurrency cap against durable state.
 */
export async function countActiveIngestionRuns(db: AppDatabase): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(ingestionRuns)
    .where(inArray(ingestionRuns.status, ['queued', 'running']));
  return Number(row?.total ?? 0);
}

/**
 * Crash recovery: runs stuck in `queued`/`running` older than `staleMinutes`
 * are marked `failed` so a crashed worker cannot strand rows forever.
 * Returns the ids of the recovered runs.
 */
export async function recoverStaleRunningRuns(
  db: AppDatabase,
  staleMinutes = 120,
): Promise<string[]> {
  const cutoff = sql`now() - make_interval(mins => ${staleMinutes})`;
  const stale = await db
    .select({ id: ingestionRuns.id })
    .from(ingestionRuns)
    .where(
      and(
        inArray(ingestionRuns.status, ['queued', 'running']),
        lt(ingestionRuns.startedAt, cutoff),
      ),
    );
  if (stale.length === 0) return [];

  await db
    .update(ingestionRuns)
    .set({
      status: 'failed',
      failureReason: 'recovered: run was still queued/running after the stale threshold; the worker likely crashed',
      completedAt: new Date(),
    })
    .where(
      and(
        inArray(ingestionRuns.id, stale.map(s => s.id)),
        inArray(ingestionRuns.status, ['queued', 'running']),
      ),
    );
  return stale.map(s => s.id);
}
