import { createHash } from 'node:crypto';
import { extractTextItems, getDocumentProxy } from 'unpdf';

export interface PdfProfileResult {
  sha256: string;
  pageCount: number;
  fileSizeBytes: number;
  hasTextLayer: boolean;
  extractedTextChars: number;
  textCharsPerPage: number[];
  printableTextRatio: number;
  tableCandidates: number;
  nativeParseConfidence: number;
  requiresOcr: boolean;
  errors: string[];
  /** Per-page positioned items, used by the deterministic native extractor. */
  pages: Array<
    Array<{
      x: number;
      y: number;
      width: number;
      height: number;
      text: string;
    }>
  >;
}

const PRINTABLE = /^[\x20-\x7E\u00A0-\u024F\u20AC]+$/;

/**
 * Deterministic PDF profiling using pdf.js (via unpdf). Computes the signals
 * consumed by the route classifier and retains positioned text items so the
 * native extractor can reconstruct table rows without re-parsing.
 */
export async function profilePdf(bytes: Buffer): Promise<PdfProfileResult> {
  const errors: string[] = [];
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const fileSizeBytes = bytes.byteLength;

  let pageCount = 0;
  let pages: PdfProfileResult['pages'] = [];

  try {
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const { totalPages, items } = await extractTextItems(pdf);
    pageCount = totalPages;
    pages = items.map(pageItems =>
      pageItems
        .map(item => ({
          x: item.x,
          y: item.y,
          width: item.width,
          height: item.height,
          text: String(item.str ?? ''),
        }))
        .filter(i => i.text.length > 0),
    );
  } catch (error) {
    errors.push(`extraction failed: ${(error as Error).message}`);
  }

  const textCharsPerPage = pages.map(page => page.reduce((sum, i) => sum + i.text.length, 0));
  const allItems = pages.flat();
  const totalChars = allItems.reduce((sum, i) => sum + i.text.length, 0);
  const printableChars = allItems.reduce(
    (sum, i) => sum + [...i.text].filter(ch => PRINTABLE.test(ch) || ch === ' ').length,
    0,
  );
  const printableTextRatio =
    totalChars === 0 ? 0 : Math.round((printableChars / totalChars) * 1e4) / 1e4;

  const tableCandidates = detectTableCandidates(pages);

  return {
    sha256,
    pageCount,
    fileSizeBytes,
    hasTextLayer: totalChars > 0 && pageCount > 0,
    extractedTextChars: totalChars,
    textCharsPerPage,
    printableTextRatio,
    tableCandidates: tableCandidates.count,
    // Heuristic confidence that a deterministic parser can recover tables:
    // structural strength times how consistently rows align to shared columns.
    nativeParseConfidence:
      pageCount === 0
        ? 0
        : Math.round(tableCandidates.strongPageShare * tableCandidates.columnConsistency * 1e4) /
          1e4,
    requiresOcr: totalChars === 0,
    errors,
    pages,
  };
}

interface TableDetection {
  count: number;
  strongPageShare: number;
  columnConsistency: number;
}

const COLUMN_TOLERANCE = 3;

/**
 * A "table candidate" is a set of >= 3 rows on a page where each row has
 * >= 2 text items sharing y-alignment within tolerance and at least two
 * distinct x positions recurring across rows (column alignment).
 *
 * `columnConsistency` scores how well multi-cell rows snap to one set of
 * canonical column positions: clean grids score near 1, ragged/multiline
 * layouts score far lower.
 */
function detectTableCandidates(pages: PdfProfileResult['pages']): TableDetection {
  let count = 0;
  let strongPages = 0;
  let consistencySum = 0;
  let consistencyPages = 0;

  for (const items of pages) {
    if (items.length < 6) continue;
    const rows = clusterRows(items);
    const multiCellRows = rows.filter(r => r.cells.length >= 2);
    if (multiCellRows.length < 3) continue;

    // Cluster ALL cell x positions into candidate columns, then keep only
    // clusters supported by at least half the multi-cell rows: clean grids
    // repeat exact column positions row after row, ragged layouts do not.
    interface ColumnCluster {
      x: number;
      rowCount: number;
    }
    const clusters: ColumnCluster[] = [];
    for (const row of multiCellRows) {
      for (const cell of row.cells) {
        const existing = clusters.find(c => Math.abs(c.x - cell.x) <= COLUMN_TOLERANCE);
        if (existing) {
          existing.x = (existing.x * existing.rowCount + cell.x) / (existing.rowCount + 1);
          existing.rowCount++;
        } else {
          clusters.push({ x: cell.x, rowCount: 1 });
        }
      }
    }

    if (clusters.length >= 2 && multiCellRows.length >= 3) {
      count++;
      const supportThreshold = Math.max(2, Math.ceil(multiCellRows.length / 2));
      const stableColumns = clusters.filter(c => c.rowCount >= supportThreshold);

      let rowScoreSum = 0;
      for (const row of multiCellRows) {
        const matched = stableColumns.filter(col =>
          row.cells.some(cell => Math.abs(cell.x - col.x) <= COLUMN_TOLERANCE),
        ).length;
        rowScoreSum += row.cells.length === 0 ? 0 : matched / Math.min(row.cells.length, Math.max(stableColumns.length, 1));
      }
      consistencySum += multiCellRows.length === 0 ? 0 : rowScoreSum / multiCellRows.length;
      consistencyPages++;

      if (
        multiCellRows.length >= 4 &&
        stableColumns.length >= 3 &&
        stabilityRatio(stableColumns.length, clusters.length) > 0.4
      ) {
        strongPages++;
      }
    }
  }

  const strongPageShare = pages.length === 0 ? 0 : strongPages / pages.length;
  const columnConsistency =
    consistencyPages === 0 ? 0 : consistencySum / consistencyPages;
  return { count, strongPageShare, columnConsistency };
}

/** Share of candidate columns that are structurally stable. */
function stabilityRatio(stable: number, total: number): number {
  return total === 0 ? 0 : stable / total;
}

/** Cluster positioned text items into visual rows via y proximity (top-down). */
export function clusterRows(items: PdfProfileResult['pages'][number]): Array<{
  y: number;
  cells: Array<{ x: number; text: string }>;
}> {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: Array<{ y: number; cells: Array<{ x: number; text: string }> }> = [];
  for (const item of sorted) {
    if (!item.text.trim()) continue;
    const tolerance = Math.max(2, item.height * 0.5);
    const row = rows.find(r => Math.abs(r.y - item.y) <= tolerance);
    if (row) {
      row.cells.push({ x: item.x, text: item.text });
    } else {
      rows.push({ y: item.y, cells: [{ x: item.x, text: item.text }] });
    }
  }
  for (const row of rows) row.cells.sort((a, b) => a.x - b.x);
  return rows;
}
