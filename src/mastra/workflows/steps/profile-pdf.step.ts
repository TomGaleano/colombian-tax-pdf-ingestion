import { createStep } from '@mastra/core/workflows';
import { z } from 'zod';
import { readFixtureBytes, currentStorageReference } from '../../../infrastructure/pdf/fixture-resolver.js';
import { profilePdf } from '../../../infrastructure/pdf/pdf-profiler.js';
import { createAppDb } from '../../../infrastructure/database/app-db.js';
import { upsertSourceDocument } from '../../../infrastructure/database/repositories/source-document.repository.js';
import { markRunRunning } from '../../../infrastructure/database/repositories/ingestion-run.repository.js';

export const profilePdfStepInput = z.object({
  ingestionRunId: z.string().uuid(),
  documentReference: z.string(),
});

/**
 * Step 1 - Profile PDF.
 * Computes SHA-256 and page-level text signals, then persists the source
 * document row before any extraction is attempted (provenance first).
 */
export const profilePdfStep = createStep({
  id: 'profile-pdf',
  inputSchema: profilePdfStepInput,
  outputSchema: z.object({
    ingestionRunId: z.string().uuid(),
    documentReference: z.string(),
    document: z.object({
      id: z.string().uuid(),
      filename: z.string(),
      sha256: z.string().length(64),
      storageReference: z.string(),
      pageCount: z.number().int(),
      fileSizeBytes: z.number().int(),
    }),
    profile: z.object({
      hasTextLayer: z.boolean(),
      extractedTextChars: z.number().int(),
      textCharsPerPage: z.array(z.number().int()),
      printableTextRatio: z.number(),
      tableCandidates: z.number().int(),
      nativeParseConfidence: z.number(),
      requiresOcr: z.boolean(),
      errors: z.array(z.string()),
      pages: z.array(
        z.array(
          z.object({
            x: z.number(),
            y: z.number(),
            width: z.number(),
            height: z.number(),
            text: z.string(),
          }),
        ),
      ),
    }),
  }),
  execute: async ({ inputData }) => {
    const { ingestionRunId, documentReference } = inputData;
    const bytes = await readFixtureBytes(documentReference);
    const profile = await profilePdf(bytes);
    const db = createAppDb();

    const document = await upsertSourceDocument(db, {
      filename: documentReference.replace(/^fixture:\/\//, ''),
      sha256: profile.sha256,
      pageCount: profile.pageCount,
      fileSizeBytes: profile.fileSizeBytes,
      storageReference: currentStorageReference(documentReference, profile.sha256),
      extractionRoute: 'manual_review', // provisional until classification
      extractionConfidence: null,
      profile: {
        hasTextLayer: profile.hasTextLayer,
        extractedTextChars: profile.extractedTextChars,
        textCharsPerPage: profile.textCharsPerPage,
        printableTextRatio: profile.printableTextRatio,
        tableCandidates: profile.tableCandidates,
        nativeParseConfidence: profile.nativeParseConfidence,
        requiresOcr: profile.requiresOcr,
        errors: profile.errors,
      },
    });

    await markRunRunning(db, ingestionRunId);

    return {
      ingestionRunId,
      documentReference,
      document: {
        id: document.id,
        filename: document.filename,
        sha256: document.sha256,
        storageReference: document.storageReference,
        pageCount: profile.pageCount,
        fileSizeBytes: profile.fileSizeBytes,
      },
      profile: {
        hasTextLayer: profile.hasTextLayer,
        extractedTextChars: profile.extractedTextChars,
        textCharsPerPage: profile.textCharsPerPage,
        printableTextRatio: profile.printableTextRatio,
        tableCandidates: profile.tableCandidates,
        nativeParseConfidence: profile.nativeParseConfidence,
        requiresOcr: profile.requiresOcr,
        errors: profile.errors,
        pages: profile.pages,
      },
    };
  },
});
