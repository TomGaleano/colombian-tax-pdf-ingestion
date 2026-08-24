import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { profilePdf } from '../../infrastructure/pdf/pdf-profiler.js';
import { readFixtureBytes } from '../../infrastructure/pdf/fixture-resolver.js';

export const pdfProfileInput = z.object({
  documentReference: z.string().min(1),
});

export const pdfProfileOutput = z.object({
  sha256: z.string(),
  pageCount: z.number().int(),
  fileSizeBytes: z.number().int(),
  hasTextLayer: z.boolean(),
  extractedTextChars: z.number().int(),
  textCharsPerPage: z.array(z.number().int()),
  printableTextRatio: z.number(),
  tableCandidates: z.number().int(),
  nativeParseConfidence: z.number(),
  requiresOcr: z.boolean(),
  errors: z.array(z.string()),
});

/** Profiles a PDF referenced as fixture:// - deterministic, no model use. */
export const pdfProfileTool = createTool({
  id: 'pdf-profile',
  description:
    'Computes SHA-256 and page-level text signals (char counts, printable ratio, table candidates) for a PDF fixture.',
  inputSchema: pdfProfileInput,
  outputSchema: pdfProfileOutput,
  execute: async (input: { documentReference: string }) => {
    const bytes = await readFixtureBytes(input.documentReference);
    const profile = await profilePdf(bytes);
    return {
      sha256: profile.sha256,
      pageCount: profile.pageCount,
      fileSizeBytes: profile.fileSizeBytes,
      hasTextLayer: profile.hasTextLayer,
      extractedTextChars: profile.extractedTextChars,
      textCharsPerPage: profile.textCharsPerPage,
      printableTextRatio: profile.printableTextRatio,
      tableCandidates: profile.tableCandidates,
      nativeParseConfidence: profile.nativeParseConfidence,
      requiresOcr: profile.requiresOcr,
      errors: profile.errors,
    };
  },
});
