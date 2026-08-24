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
      uvtValueCop = normalizeDecimalText(metadata.uvtValueCop);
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

    // Open-ended upper bounds already arrive as null from extractors; any
    // leftover "en adelante"-style text is cleared here deterministically.
    for (const bracket of brackets) {
      if (/en\s+adelante|en adelante/i.test(bracket.formulaText ?? '')) continue;
      if (bracket.rawText && /en\s+adelante/i.test(bracket.rawText)) {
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
