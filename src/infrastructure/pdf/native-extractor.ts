import type { ExtractedRecordProposal, ExtractionResult } from '../../domain/schemas/tax-record.schema.js';
import type { TABLE_TYPES } from '../../domain/constants/taxonomy.js';
import type { PdfProfileResult } from './pdf-profiler.js';
import { clusterRows } from './pdf-profiler.js';

export interface NativeExtractionOutput {
  results: ExtractionResult[];
  /** Human-readable notes about what the deterministic parser detected. */
  notes: string[];
}

type TextItem = PdfProfileResult['pages'][number][number];

const HEADER_KEYWORDS = [
  'uvt',
  '%',
  'tarifa',
  'renta',
  'ingresos',
  'base',
  'concepto',
  'honorarios',
  'dividendos',
  'ganancias',
  'declarante',
  'no declarante',
  'en adelante',
  'desde',
  'hasta',
];

function isHeaderRow(rowText: string): boolean {
  const lower = rowText.toLowerCase();
  return HEADER_KEYWORDS.filter(kw => lower.includes(kw)).length >= 2;
}

function looksNumeric(cell: string): boolean {
  return /^[\d.,\s$\u00A0%-]+$/.test(cell.trim()) && /\d/.test(cell);
}

/**
 * Deterministic native table extraction: reconstructs rows from positioned
 * text items, finds the header row, then emits typed record proposals without
 * any model involvement.
 */
export function extractTablesNatively(profile: {
  pages: PdfProfileResult['pages'];
}): NativeExtractionOutput {
  const notes: string[] = [];
  const results: ExtractionResult[] = [];

  for (let pageIndex = 0; pageIndex < profile.pages.length; pageIndex++) {
    const page = profile.pages[pageIndex]!;
    const pageNumber = pageIndex + 1;
    if (page.length === 0) continue;

    const rows = clusterRows(page);

    const headerIndex = rows.findIndex(r => isHeaderRow(r.cells.map(c => c.text).join(' ')));
    if (headerIndex === -1) {
      notes.push(`page ${pageNumber}: no recognizable header row`);
      continue;
    }

    const header = rows[headerIndex]!;
    const headerText = header.cells.map(c => c.text).join(' ').toLowerCase();
    const pageText = page.map(i => i.text).join(' ').toLowerCase();
    const conceptTable =
      headerText.includes('concepto') ||
      headerText.includes('honorarios') ||
      headerText.includes('declarante');
    const tableType: (typeof TABLE_TYPES)[number] = conceptTable
      ? 'retencion_por_concepto'
      : detectBracketTableType(headerText) !== 'otro'
        ? detectBracketTableType(headerText)
        : detectBracketTableType(pageText);

    const records: ExtractedRecordProposal[] = [];

    for (let i = headerIndex + 1; i < rows.length; i++) {
      const row = rows[i]!;
      const cells = row.cells.map(c => c.text.trim());
      const rowText = cells.join(' ');
      const evidence = rowText.slice(0, 300);
      if (!rowText || !/\d|adelante/i.test(rowText)) continue;

      if (conceptTable) {
        records.push({
          kind: 'withholding_concept',
          tableType,
          taxYear: null,
          conceptName: guessConceptName(cells),
          conceptCode: null,
          filerType: guessFilerType(cells),
          minBaseUvt: firstNumberish(cells),
          minBaseCop: null,
          rate: firstPercentish(cells),
          legalArticle: null,
          sourcePage: pageNumber,
          sourceRow: String(i - headerIndex),
          sourceEvidence: evidence,
          rawText: rowText,
        });
      } else {
        const parsed = parseBracketCells(cells);
        if (!parsed) continue;
        records.push({
          kind: 'bracket',
          tableType,
          taxYear: null,
          filingStatus: null,
          incomeLowerUvt: parsed.lower,
          incomeUpperUvt: parsed.upper,
          incomeLowerCop: null,
          incomeUpperCop: null,
          marginalRate: firstPercentish(cells),
          baseDeductionUvt: null,
          formulaText: null,
          sourcePage: pageNumber,
          sourceRow: String(i - headerIndex),
          sourceEvidence: evidence,
          rawText: rowText,
        });
      }
    }

    if (records.length > 0) {
      notes.push(`page ${pageNumber}: ${records.length} ${tableType} records parsed natively`);
      results.push({
        metadata: {
          tableType,
          name: null,
          legalBasis: findLegalBasis(pageText),
          decreeResolucion: findDecree(pageText),
          taxYear: findTaxYear(pageText),
          uvtValueCop: findUvtValueInText(page),
          effectiveFrom: null,
          effectiveTo: null,
        },
        records,
      });
    }
  }

  return { results, notes };
}

function detectBracketTableType(headerText: string): (typeof TABLE_TYPES)[number] {
  if (/ganancia/i.test(headerText)) return 'ganancias_ocasionales';
  if (/salario|labor|trabajo/i.test(headerText)) return 'retencion_salarios';
  if (/persona natural|renta líquida|renta liquida/i.test(headerText)) return 'renta_personas_naturales';
  return 'otro';
}

/** "Artículo 383 del Estatuto Tributario" style references. */
function findLegalBasis(pageText: string): string | null {
  const match = /art[ií]culo\s+\d+[a-z]?\s*(?:del\s+)?(?:e\.?t\.?|estatuto tributario)[^\n]{0,80}/i.exec(
    pageText,
  );
  if (match) return match[0].trim().slice(0, 200);
  const bare = /art[ií]culo\s+\d+[^\n]{0,60}/i.exec(pageText);
  return bare?.[0]?.trim().slice(0, 200) ?? null;
}

/** "Decreto 0163 de 2024" / "Ley 2277 de 2022" / "Resolución ..." references. */
function findDecree(pageText: string): string | null {
  const match =
    /decreto\s*[\d.]+\s+de\s+20\d{2}/i.exec(pageText) ??
    /ley\s*\d+\s+de\s+20\d{2}/i.exec(pageText) ??
    /resoluci[oó]n\s*[\d.]+\s+de\s+20\d{2}/i.exec(pageText);
  return match?.[0]?.trim() ?? null;
}

/** First plausible taxable year in the page text. */
function findTaxYear(pageText: string): number | null {
  const matches = pageText.match(/\b20\d{2}\b/g) ?? [];
  for (const candidate of matches) {
    const year = Number(candidate);
    if (year >= 1990 && year <= 2100) return year;
  }
  return null;
}

function guessConceptName(cells: string[]): string {
  const nonNumeric = cells.find(c => !looksNumeric(c) && !/^\d+%?$/.test(c));
  return (nonNumeric ?? cells[0] ?? 'concepto').slice(0, 120);
}

function guessFilerType(cells: string[]): 'declarante' | 'no_declarante' | 'ambos' | null {
  const joined = cells.join(' ').toLowerCase();
  if (/no declarante/.test(joined)) return 'no_declarante';
  if (/declarante/.test(joined)) return 'declarante';
  return null;
}

/**
 * Extracts bracket bounds from a row's cells. Handles both explicit range
 * labels ("0-95", "2300 - en adelante") and separate bound columns.
 */
function parseBracketCells(cells: string[]): { lower: string; upper: string | null } | null {
  const openEnded = cells.some(c => /en\s+adelante/i.test(c));
  for (const cell of cells) {
    const rangeMatch = /^(\d+(?:[.,]\d+)*)\s*-\s*(\d+(?:[.,]\d+)*)$/.exec(cell.trim());
    if (rangeMatch) {
      return { lower: rangeMatch[1]!, upper: rangeMatch[2]! };
    }
    if (/^en\s+adelante$/i.test(cell.trim())) {
      // Range label with only an open end; lower bound must come from another cell.
      continue;
    }
  }

  const numbers = cells.filter(
    c => /^-?\d+(?:[.,]\d+)*$/.test(c.trim()) || /^\$\s*[\d.,]+$/.test(c.trim()),
  );
  if (numbers.length === 0 && !openEnded) return null;
  if (numbers.length === 0) return null;

  if (openEnded && numbers.length === 1) {
    return { lower: numbers[0]!.trim(), upper: null };
  }
  const lower = numbers[0]!.trim();
  const upper = openEnded ? null : (numbers[1]?.trim() ?? null);
  return { lower, upper };
}

function firstNumberish(cells: string[]): string | null {
  for (const cell of cells) {
    const trimmed = cell.trim();
    if (/^[\d.,\s$]+\d$/.test(trimmed) && /\d/.test(trimmed)) return trimmed;
  }
  return null;
}

function firstPercentish(cells: string[]): string | null {
  for (const cell of cells) {
    if (/%/.test(cell)) return cell.trim();
  }
  return null;
}

/** Finds "valor UVT" declarations like "UVT $46.096" or "COP 1.700,00". */
function findUvtValueInText(items: TextItem[]): string | null {
  const text = items.map(i => i.text).join(' ');
  const uvtIndex = text.search(/uvt/i);
  if (uvtIndex === -1) return null;
  const window = text.slice(Math.max(0, uvtIndex - 40), uvtIndex + 120);
  const moneyMatch =
    /(?:COP|\$)\s*(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?)/i.exec(window) ??
    /(?:COP|\$)\s*(\d{4,7}(?:,\d{1,2})?)/i.exec(window) ??
    /\b(\d{2,3}\.\d{3})\b/.exec(window);
  return moneyMatch?.[1] ?? null;
}
