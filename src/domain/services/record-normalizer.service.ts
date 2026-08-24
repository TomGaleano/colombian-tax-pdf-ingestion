import type {
  BracketProposal,
  ConceptProposal,
  ExtractionResult,
  NormalizedBracket,
  NormalizedConcept,
  NormalizedTable,
  TableMetadata,
} from '../schemas/tax-record.schema';
import { PARSER_VERSION } from '../constants/taxonomy';
import {
  normalizeDecimalText,
  normalizeRate,
  normalizeUvtValueCop,
  uvtToCop,
} from './number-normalization.service';

/** Deterministic table identity within a document. */
export function buildTableSourceKey(metadata: TableMetadata): string {
  const year = metadata.taxYear ?? 'unknown';
  return `${metadata.tableType}:${year}`;
}

function normalizeBracket(
  proposal: BracketProposal,
  order: number,
  uvtValueCop: string | null,
): NormalizedBracket {
  return {
    rangeOrder: order,
    filingStatus: proposal.filingStatus?.trim() || null,
    incomeLowerUvt: normalizeDecimalText(proposal.incomeLowerUvt),
    incomeUpperUvt: normalizeDecimalText(proposal.incomeUpperUvt),
    incomeLowerCop:
      normalizeDecimalText(proposal.incomeLowerCop) ??
      uvtToCop(normalizeDecimalText(proposal.incomeLowerUvt), uvtValueCop),
    incomeUpperCop:
      normalizeDecimalText(proposal.incomeUpperCop) ??
      uvtToCop(normalizeDecimalText(proposal.incomeUpperUvt), uvtValueCop),
    marginalRate: normalizeRate(proposal.marginalRate),
    baseDeductionUvt: normalizeDecimalText(proposal.baseDeductionUvt),
    formulaText: proposal.formulaText?.trim() || null,
    sourcePage: proposal.sourcePage,
    sourceRow: proposal.sourceRow?.trim() || null,
    sourceEvidence: proposal.sourceEvidence.trim(),
    rawText: proposal.rawText ?? null,
  };
}

function normalizeConcept(proposal: ConceptProposal, uvtValueCop: string | null): NormalizedConcept {
  return {
    conceptName: proposal.conceptName.trim(),
    conceptCode: proposal.conceptCode?.trim() || null,
    filerType: proposal.filerType ?? null,
    minBaseUvt: normalizeDecimalText(proposal.minBaseUvt),
    minBaseCop:
      normalizeDecimalText(proposal.minBaseCop) ??
      uvtToCop(normalizeDecimalText(proposal.minBaseUvt), uvtValueCop),
    rate: normalizeRate(proposal.rate),
    legalArticle: proposal.legalArticle?.trim() || null,
    sourcePage: proposal.sourcePage,
    sourceRow: proposal.sourceRow?.trim() || null,
    sourceEvidence: proposal.sourceEvidence.trim(),
    rawText: proposal.rawText ?? null,
  };
}

export interface NormalizationOutput {
  tables: NormalizedTable[];
  /** Rows dropped because their numbers could not be parsed; never silently. */
  normalizationErrors: Array<{ recordIndex: number; reason: string }>;
}

/**
 * Deterministic conversion of extraction proposals into canonical records:
 * Colombian number formats, percent-to-decimal rates, open-ended upper bounds
 * ("en adelante", "En adelante" etc.) become NULL. Raw evidence is preserved.
 */
export function normalizeExtractionResults(results: ExtractionResult[]): NormalizationOutput {
  const tables: NormalizedTable[] = [];
  const normalizationErrors: NormalizationOutput['normalizationErrors'] = [];

  for (const result of results) {
    const metadata = { ...result.metadata };
    let uvtValueCop: string | null;
    try {
      uvtValueCop = normalizeUvtValueCop(metadata.uvtValueCop);
    } catch (error) {
      normalizationErrors.push({
        recordIndex: -1,
        reason: `table UVT value unparsable: ${(error as Error).message}`,
      });
      uvtValueCop = null;
    }

    const brackets: NormalizedBracket[] = [];
    const concepts: NormalizedConcept[] = [];

    result.records.forEach((record, index) => {
      try {
        if (record.kind === 'bracket') {
          brackets.push(normalizeBracket(record, brackets.length, uvtValueCop));
        } else {
          concepts.push(normalizeConcept(record, uvtValueCop));
        }
      } catch (error) {
        normalizationErrors.push({ recordIndex: index, reason: (error as Error).message });
      }
    });

    // Open-ended upper bounds: any "en adelante"-style marker in the raw row
    // text or the formula must clear the derived upper bound deterministically.
    for (const bracket of brackets) {
      const evidenceText = `${bracket.rawText ?? ''} ${bracket.formulaText ?? ''}`;
      if (/\ben\s+adelante\b/i.test(evidenceText)) {
        bracket.incomeUpperUvt = null;
        bracket.incomeUpperCop = null;
      }
    }

    tables.push({
      sourceKey: buildTableSourceKey(metadata),
      metadata: { ...metadata, uvtValueCop },
      brackets,
      concepts,
    });
  }

  return { tables, normalizationErrors };
}

export const currentParserVersion: string = PARSER_VERSION;

/**
 * Merge per-page (or per-chunk) extraction results into one candidate.
 * Metadata merges by "declared wins": null fields from one page never
 * overwrite values already seen. Records are concatenated in page order.
 */
export function mergeExtractionResults(results: ExtractionResult[]): ExtractionResult {
  const metadata = results.slice(1).reduce((acc, meta) => {
    return {
      tableType: meta.metadata.tableType ?? acc.tableType,
      name: meta.metadata.name ?? acc.name,
      legalBasis: meta.metadata.legalBasis ?? acc.legalBasis,
      decreeResolucion: meta.metadata.decreeResolucion ?? acc.decreeResolucion,
      taxYear: meta.metadata.taxYear ?? acc.taxYear,
      uvtValueCop: meta.metadata.uvtValueCop ?? acc.uvtValueCop,
      effectiveFrom: meta.metadata.effectiveFrom ?? acc.effectiveFrom,
      effectiveTo: meta.metadata.effectiveTo ?? acc.effectiveTo,
    };
  }, results[0]!.metadata);
  return { metadata, records: results.flatMap(r => r.records) };
}
