import { eq } from 'drizzle-orm';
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

export async function createIngestionRun(db: AppDatabase, documentId: string | null) {
  const [row] = await db.insert(ingestionRuns).values({ documentId }).returning();
  return row!;
}

export async function markRunRunning(db: AppDatabase, runId: string) {
  await db.update(ingestionRuns).set({ status: 'running' }).where(eq(ingestionRuns.id, runId));
}

export async function attachMastraRunId(db: AppDatabase, runId: string, mastraRunId: string) {
  await db.update(ingestionRuns).set({ mastraRunId }).where(eq(ingestionRuns.id, runId));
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
