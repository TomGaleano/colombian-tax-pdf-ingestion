import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { renderPdfPages, selectPagesForVision } from '../../infrastructure/pdf/pdf-renderer.js';
import { readFixtureBytes } from '../../infrastructure/pdf/fixture-resolver.js';

export const pdfRenderInput = z.object({
  documentReference: z.string().min(1),
  maxPages: z.number().int().min(1).max(10).default(4),
});

export const pdfRenderOutput = z.object({
  pages: z.array(
    z.object({
      page: z.number().int(),
      base64: z.string(),
      width: z.number(),
      height: z.number(),
    }),
  ),
  selectedPages: z.array(z.number().int()),
});

/** Renders selected PDF pages to PNG base64 for vision models (MuPDF WASM). */
export const pdfRenderTool = createTool({
  id: 'pdf-render',
  description:
    'Renders the least-text-covered pages of a PDF to PNG images so a vision model can transcribe scanned tables.',
  inputSchema: pdfRenderInput,
  outputSchema: pdfRenderOutput,
  execute: async (input: { documentReference: string; maxPages?: number }) => {
    const bytes = await readFixtureBytes(input.documentReference);
    const { textCharsPerPage } = await import('../../infrastructure/pdf/pdf-profiler.js').then(m =>
      m.profilePdf(bytes),
    );
    const selectedPages = selectPagesForVision(textCharsPerPage, input.maxPages);
    const pages = renderPdfPages(bytes, selectedPages);
    return { pages, selectedPages };
  },
});
