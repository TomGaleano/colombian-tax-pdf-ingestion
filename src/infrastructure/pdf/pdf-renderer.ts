import mupdf from 'mupdf';

export interface RenderedPage {
  page: number;
  base64: string;
  width: number;
  height: number;
}

/** Maximum output dimension on the longest edge after scaling. */
const MAX_RENDER_DIMENSION = 2000;

/**
 * Renders PDF pages to PNG images using the MuPDF WASM runtime (no native
 * binaries). Used by the vision extraction route only. The requested scale is
 * clamped so already-high-resolution pages stay within MAX_RENDER_DIMENSION,
 * keeping vision payloads small and fast.
 */
export function renderPdfPages(
  bytes: Buffer,
  pageNumbers: number[],
  requestedScale = 2,
): RenderedPage[] {
  const doc = mupdf.Document.openDocument(new Uint8Array(bytes), 'application/pdf');
  const rendered: RenderedPage[] = [];

  for (const pageNumber of pageNumbers) {
    if (pageNumber < 1 || pageNumber > doc.countPages()) {
      continue;
    }
    const page = doc.loadPage(pageNumber - 1);
    try {
      const bounds = page.getBounds();
      const width = bounds[2] - bounds[0];
      const height = bounds[3] - bounds[1];
      const longestEdge = Math.max(width, height);
      const scale = Math.min(requestedScale, MAX_RENDER_DIMENSION / Math.max(longestEdge, 1));
      const matrix = mupdf.Matrix.scale(scale, scale);
      const pixmap = page.toPixmap(matrix, mupdf.ColorSpace.DeviceRGB, false, true);
      try {
        const png = pixmap.asPNG();
        rendered.push({
          page: pageNumber,
          base64: Buffer.from(png).toString('base64'),
          width: Math.round(width),
          height: Math.round(height),
        });
      } finally {
        pixmap.destroy();
      }
    } finally {
      page.destroy();
    }
  }

  return rendered;
}

/** Choose which pages to render: prefer pages with table candidates, capped. */
export function selectPagesForVision(
  textCharsPerPage: number[],
  maxPages = 4,
): number[] {
  const candidates = textCharsPerPage
    .map((chars, index) => ({ page: index + 1, chars }))
    .sort((a, b) => a.chars - b.chars)
    .slice(0, maxPages)
    .map(c => c.page)
    .sort((a, b) => a - b);
  return candidates.length > 0 ? candidates : Array.from({ length: Math.min(maxPages, textCharsPerPage.length) }, (_, i) => i + 1);
}
