import { describe, expect, it } from 'vitest';
import {
  buildTableSourceKey,
  mergeExtractionResults,
  normalizeExtractionResults,
} from '../../src/domain/services/record-normalizer.service';
import type { ExtractionResult } from '../../src/domain/schemas/tax-record.schema';

const metadata = {
  tableType: 'retencion_salarios' as const,
  name: 'Retención en la fuente por rentas de trabajo',
  legalBasis: 'Artículo 383 del Estatuto Tributario',
  decreeResolucion: 'Decreto 0163 de 2024',
  taxYear: 2025,
  uvtValueCop: '46096',
  effectiveFrom: '2025-01-01' as string | null,
  effectiveTo: null,
};

function bracket(overrides: Partial<ExtractionResult['records'][number]> = {}): ExtractionResult['records'][number] {
  return {
    kind: 'bracket',
    tableType: 'retencion_salarios',
    taxYear: 2025,
    filingStatus: null,
    incomeLowerUvt: '95',
    incomeUpperUvt: '150',
    incomeLowerCop: null,
    incomeUpperCop: null,
    marginalRate: '19%',
    baseDeductionUvt: null,
    formulaText: null,
    sourcePage: 1,
    sourceRow: '2',
    sourceEvidence: 'Desde 95 hasta 150 UVT',
    rawText: '95 - 150 UVT | 19%',
    ...overrides,
  } as ExtractionResult['records'][number];
}

describe('buildTableSourceKey', () => {
  it('is tableType:taxYear', () => {
    expect(buildTableSourceKey(metadata)).toBe('retencion_salarios:2025');
  });

  it('uses "unknown" when the year is missing', () => {
    expect(buildTableSourceKey({ ...metadata, taxYear: null })).toBe('retencion_salarios:unknown');
  });
});

describe('normalizeExtractionResults', () => {
  it('normalizes numbers, rates and derives COP from UVT', () => {
    const [table] = normalizeExtractionResults([{ metadata, records: [bracket()] }]).tables;
    expect(table!.metadata.uvtValueCop).toBe('46096');
    const row = table!.brackets[0]!;
    expect(row.incomeLowerUvt).toBe('95');
    expect(row.incomeUpperUvt).toBe('150');
    expect(row.incomeLowerCop).toBe('4379120'); // 95 x 46096
    expect(row.incomeUpperCop).toBe('6914400'); // 150 x 46096
    expect(row.marginalRate).toBe('0.19');
  });

  it('retains filingStatus instead of discarding it', () => {
    const [table] = normalizeExtractionResults([
      { metadata, records: [bracket({ filingStatus: 'declarante' })] },
    ]).tables;
    expect(table!.brackets[0]!.filingStatus).toBe('declarante');
  });

  it('clears open-ended upper bounds found in rawText or formulaText', () => {
    // Regression: the old logic skipped clearing when formulaText mentioned
    // "en adelante" — exactly inverted.
    const withRawMarker = bracket({
      rawText: '2300 UVT en adelante | 39%',
      formulaText: null,
      incomeUpperUvt: '9999',
      incomeUpperCop: '9999',
    });
    const withFormulaMarker = bracket({
      rawText: 'row 7',
      formulaText: '(Base en adelante)*39% + 44 UVT',
      incomeUpperUvt: '9999',
      incomeUpperCop: '9999',
    });
    const untouched = bracket();

    const [table] = normalizeExtractionResults([
      { metadata, records: [withRawMarker, withFormulaMarker, untouched] },
    ]).tables;
    expect(table!.brackets[0]!.incomeUpperUvt).toBeNull();
    expect(table!.brackets[0]!.incomeUpperCop).toBeNull();
    expect(table!.brackets[1]!.incomeUpperUvt).toBeNull();
    expect(table!.brackets[1]!.incomeUpperCop).toBeNull();
    // No marker -> bounds survive.
    expect(table!.brackets[2]!.incomeUpperUvt).toBe('150');
  });

  it('reports unparsable numbers as errors instead of dropping them silently', () => {
    const output = normalizeExtractionResults([
      { metadata, records: [bracket({ incomeLowerUvt: '95.123' })] },
    ]);
    expect(output.tables[0]!.brackets).toHaveLength(0);
    expect(output.normalizationErrors).toHaveLength(1);
    expect(output.normalizationErrors[0]?.reason).toMatch(/ambiguous separator/i);
  });

  it('parses the annual UVT value in its unambiguous context', () => {
    const [table] = normalizeExtractionResults([
      { metadata: { ...metadata, uvtValueCop: '46.096' }, records: [] },
    ]).tables;
    expect(table!.metadata.uvtValueCop).toBe('46096');
  });

  it('keeps a bad UVT value out of the table but records why', () => {
    const output = normalizeExtractionResults([
      { metadata: { ...metadata, uvtValueCop: '1,2,3' }, records: [] },
    ]);
    expect(output.tables[0]?.metadata.uvtValueCop).toBeNull();
    expect(output.normalizationErrors[0]?.recordIndex).toBe(-1);
  });
});

describe('mergeExtractionResults', () => {
  it('merges per-page results: declared metadata wins, records concatenate in order', () => {
    const pageOne: ExtractionResult = {
      metadata: { ...metadata, decreeResolucion: null },
      records: [bracket({ sourcePage: 1 })],
    };
    const pageTwo: ExtractionResult = {
      metadata: { ...metadata, decreeResolucion: 'Decreto 0163 de 2024' },
      records: [bracket({ sourcePage: 2, sourceRow: '1' })],
    };

    const merged = mergeExtractionResults([pageOne, pageTwo]);
    expect(merged.metadata.decreeResolucion).toBe('Decreto 0163 de 2024');
    expect(merged.metadata.uvtValueCop).toBe('46096');
    expect(merged.records.map(r => r.sourcePage)).toEqual([1, 2]);
  });
});
