import { eq } from 'drizzle-orm';
import type { AppDatabase } from '../app-db.js';
import { sourceDocuments } from '../schema/index.js';

export interface UpsertSourceDocumentInput {
  filename: string;
  sha256: string;
  pageCount: number;
  fileSizeBytes: number | null;
  storageReference: string;
  extractionRoute: string;
  extractionConfidence: string | null;
  profile: unknown;
}

export async function upsertSourceDocument(db: AppDatabase, input: UpsertSourceDocumentInput) {
  const [row] = await db
    .insert(sourceDocuments)
    .values({
      filename: input.filename,
      sha256: input.sha256,
      pageCount: input.pageCount,
      fileSizeBytes: input.fileSizeBytes,
      storageReference: input.storageReference,
      extractionRoute: input.extractionRoute,
      extractionConfidence: input.extractionConfidence,
      profile: input.profile as never,
    })
    .onConflictDoUpdate({
      target: sourceDocuments.sha256,
      set: {
        filename: input.filename,
        pageCount: input.pageCount,
        fileSizeBytes: input.fileSizeBytes,
        storageReference: input.storageReference,
        extractionRoute: input.extractionRoute,
        extractionConfidence: input.extractionConfidence,
        profile: input.profile as never,
        ingestedAt: new Date(),
      },
    })
    .returning();
  return row!;
}

export async function findSourceDocumentBySha256(db: AppDatabase, sha256: string) {
  const [row] = await db.select().from(sourceDocuments).where(eq(sourceDocuments.sha256, sha256));
  return row ?? null;
}
