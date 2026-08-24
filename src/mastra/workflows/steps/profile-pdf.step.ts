import { createStep } from '@mastra/core/workflows';
import { z } from 'zod';
import { profileStepOutputSchema } from '../schemas.js';
import { readFixtureBytes, currentStorageReference } from '../../../infrastructure/pdf/fixture-resolver.js';
import { profilePdf } from '../../../infrastructure/pdf/pdf-profiler.js';
import { createAppDb } from '../../../infrastructure/database/app-db.js';
import { upsertSourceDocument } from '../../../infrastructure/database/repositories/source-document.repository.js';
import {
  attachIngestionDocumentId,
  markRunRunning,
} from '../../../infrastructure/database/repositories/ingestion-run.repository.js';

export const profilePdfStepInput = z.object({
  ingestionRunId: z.string().uuid(),
  documentReference: z.string(),
});

/**
 * Step 1 - Profile PDF.
 * Computes SHA-256 and page-level text signals, then persists the source
 * document row before any extraction is attempted (provenance first) and
 * links the ingestion run to that document (GET /v1/ingestions/:id).
 */
export const profilePdfStep = createStep({
  id: 'profile-pdf',
  inputSchema: profilePdfStepInput,
  outputSchema: profileStepOutputSchema,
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
    await attachIngestionDocumentId(db, ingestionRunId, document.id);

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

