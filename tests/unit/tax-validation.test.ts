import { describe, expect, it } from 'vitest';
import {
  isPublishableProposal,
  meetsPublishThreshold,
  validateNormalizedTables,
} from '../../src/domain/services/tax-validation.service';
import type { ExtractionResult, NormalizedTable } from '../../src/domain/schemas/tax-record.schema';

function validTable(overrides: Partial<NormalizedTable> = {}): NormalizedTable {
  return {
    sourceKey: 'retencion_salarios:2025',
    metadata: {
      tableType: 'retencion_salarios',
      name: 'Retención en la fuente por rentas de trabajo',
      legalBasis: 'Artículo 383 Estatuto Tributario',
      decreeResolucion: null,
      taxYear: 2025,
      uvtValueCop: '46096',
      effectiveFrom: '2025-01-01',
      effectiveTo: null,
    },
    brackets: [
      {
        rangeOrder: 0,
        filingStatus: null,
        incomeLowerUvt: '0',
        incomeUpperUvt: '95',
        incomeLowerCop: '0',
        incomeUpperCop: '4379120',
        marginalRate: '0',
        baseDeductionUvt: '0',
        formulaText: '0 UVT',
        sourcePage: 1,
        sourceRow: '1',
        sourceEvidence: 'Desde 0 hasta 95 UVT',
        rawText: '0 - 95 UVT | 0%',
      },
      {
        rangeOrder: 1,
        filingStatus: null,
        incomeLowerUvt: '95',
        incomeUpperUvt: '150',
        incomeLowerCop: '4379120',
        incomeUpperCop: '6914400',
        marginalRate: '0.19',
        baseDeductionUvt: '0',
        formulaText: '(Ingresos lab-95 UVT)*19%',
        sourcePage: 1,
        sourceRow: '2',
        sourceEvidence: 'Desde 95 hasta 150 UVT',
        rawText: '95 - 150 UVT | 19%',
      },
      {
        rangeOrder: 2,
        filingStatus: null,
        incomeLowerUvt: '150',
        incomeUpperUvt: null,
        incomeLowerCop: '6914400',
        incomeUpperCop: null,
        marginalRate: '0.28',
        baseDeductionUvt: '10.55',
        formulaText: '(Ingresos lab-150 UVT)*28% + 10,55 UVT',
        sourcePage: 1,
        sourceRow: '3',
        sourceEvidence: 'De 150 UVT en adelante',
        rawText: '150 en adelante UVT | 28%',
      },
    ],
    concepts: [],
    ...overrides,
  };
}

describe('validateNormalizedTables', () => {
  it('accepts a well-formed bracket table', () => {
    const report = validateNormalizedTables([validTable()]);
    expect(report.rejected).toHaveLength(0);
    expect(report.accepted).toHaveLength(1);
    expect(report.score).toBe(1);
    expect(meetsPublishThreshold(report.score)).toBe(true);
  });

  it('rejects lower > upper', () => {
    const table = validTable();
    table.brackets[0]!.incomeLowerUvt = '100';
    const report = validateNormalizedTables([table]);
    expect(report.accepted).toHaveLength(0);
    expect(report.rejected[0]?.errors.some(e => e.message.includes('exceeds'))).toBe(true);
  });

  it('rejects rates outside [0,1]', () => {
    const table = validTable();
    table.brackets[1]!.marginalRate = '19';
    const report = validateNormalizedTables([table]);
    expect(report.rejected).toHaveLength(1);
    expect(report.rejected[0]?.errors.some(e => e.field.includes('marginalRate'))).toBe(true);
  });

  it('rejects overlapping brackets', () => {
    const table = validTable();
    table.brackets[1]!.incomeLowerUvt = '90';
    table.brackets[1]!.incomeLowerCop = null;
    table.brackets[2]!.incomeLowerCop = null;
    table.brackets[0]!.incomeUpperCop = null;
    table.brackets[1]!.incomeUpperCop = null;
    table.brackets[2]!.incomeUpperCop = null;
    const report = validateNormalizedTables([table]);
    expect(report.rejected[0]?.errors.some(e => e.message.includes('not contiguous'))).toBe(true);
  });

  it('rejects an open-ended bracket that is not last', () => {
    const table = validTable();
    (table.brackets[0] as NonNullable<typeof table.brackets[0]>).incomeUpperUvt = null;
    // A bound in either column closes the range; both must be absent for the
    // bracket to be genuinely open-ended.
    table.brackets[0]!.incomeUpperCop = null;
    const report = validateNormalizedTables([table]);
    expect(report.rejected[0]?.errors.some(e => e.message.includes('open-ended'))).toBe(true);
  });

  it('rejects missing legal basis or tax year', () => {
    const noBasis = validTable();
    noBasis.metadata.legalBasis = null;
    const noYear = validTable();
    noYear.metadata.taxYear = null;
    for (const table of [noBasis, noYear]) {
      const report = validateNormalizedTables([table]);
      expect(report.rejected).toHaveLength(1);
    }
  });

  it('rejects derived COP values without declared UVT value', () => {
    const table = validTable();
    table.metadata.uvtValueCop = null;
    const report = validateNormalizedTables([table]);
    expect(report.rejected[0]?.errors.some(e => e.field === 'uvtValueCop')).toBe(true);
  });

  it('rejects duplicate concept identity and out-of-range concept rate', () => {
    const base = validTable({ brackets: [] });
    base.concepts = [
      {
        conceptName: 'Honorarios y comisiones',
        conceptCode: '38801',
        filerType: 'declarante',
        minBaseUvt: '27',
        minBaseCop: null,
        rate: '0.10',
        legalArticle: 'Artículo 388 E.T.',
        sourcePage: 2,
        sourceRow: '1',
        sourceEvidence: 'Honorarios: base 27 UVT, tarifa 10%',
        rawText: null,
      },
      {
        conceptName: 'Honorarios y comisiones',
        conceptCode: null,
        filerType: 'declarante',
        minBaseUvt: '27',
        minBaseCop: null,
        rate: '1.5',
        legalArticle: null,
        sourcePage: 2,
        sourceRow: '2',
        sourceEvidence: 'duplicate row',
        rawText: null,
      },
    ];
    const report = validateNormalizedTables([base]);
    expect(report.rejected).toHaveLength(1);
    const messages = report.rejected[0]!.errors.map(e => e.message).join('; ');
    expect(messages).toContain('duplicate concept');
    expect(messages).toContain('rate must be between 0 and 1');
  });

  it('scores partial acceptance below threshold', () => {
    const good = validTable();
    const bad = validTable();
    bad.sourceKey = 'retencion_salarios:2024';
    bad.brackets[0]!.marginalRate = '99';
    const report = validateNormalizedTables([good, bad]);
    expect(report.accepted).toHaveLength(1);
    expect(report.rejected).toHaveLength(1);
    expect(report.totalProposedRecords).toBe(6);
    expect(report.totalAcceptedRecords).toBe(3);
    expect(report.score).toBeCloseTo(0.5);
    expect(meetsPublishThreshold(report.score)).toBe(false);
  });

  it('rejects a gap between ladder brackets (contiguity rule)', () => {
    const table = validTable();
    table.brackets[1]!.incomeLowerUvt = '96';
    table.brackets[1]!.incomeLowerCop = String(96 * 46096);
    const report = validateNormalizedTables([table]);
    expect(report.rejected).toHaveLength(1);
    expect(report.rejected[0]?.errors.some(e => e.message.includes('not contiguous'))).toBe(true);
  });

  it('rejects ladder brackets without a marginal rate', () => {
    const table = validTable();
    table.brackets[1]!.marginalRate = null;
    const report = validateNormalizedTables([table]);
    expect(report.rejected[0]?.errors.some(e => e.field.includes('marginalRate'))).toBe(true);
  });

  it('validates COP-side bounds on COP-only rows (no UVT column)', () => {
    // ganancias_ocasionales lists per-concept ranges that may be COP-only.
    const copOnly: NormalizedTable = {
      ...validTable(),
      sourceKey: 'ganancias_ocasionales:2025',
      metadata: { ...validTable().metadata, tableType: 'ganancias_ocasionales' },
      brackets: [
        {
          rangeOrder: 0,
          filingStatus: null,
          incomeLowerUvt: null,
          incomeUpperUvt: null,
          incomeLowerCop: '1596.93',
          incomeUpperCop: '28335.26',
          marginalRate: '0.15',
          baseDeductionUvt: null,
          formulaText: null,
          sourcePage: 1,
          sourceRow: '1',
          sourceEvidence: 'COP-only range',
          rawText: '1596,93 - 28.335,26',
        },
        {
          rangeOrder: 1,
          filingStatus: null,
          incomeLowerUvt: null,
          incomeUpperUvt: null,
          incomeLowerCop: '50000',
          incomeUpperCop: '10', // lower > upper in the COP column
          marginalRate: '0.16',
          baseDeductionUvt: null,
          formulaText: null,
          sourcePage: 1,
          sourceRow: '2',
          sourceEvidence: 'broken COP range',
          rawText: '50.000 - 10',
        },
      ],
      concepts: [],
    };
    const report = validateNormalizedTables([copOnly]);
    expect(report.rejected).toHaveLength(1);
    expect(report.rejected[0]?.errors.some(e => e.message.includes('COP lower bound 50000 exceeds upper bound 10'))).toBe(true);

    copOnly.brackets[1]!.incomeUpperCop = '-5';
    const negative = validateNormalizedTables([copOnly]);
    expect(negative.rejected[0]?.errors.some(e => e.message.includes('COP upper bound must be non-negative'))).toBe(true);
  });

  it('rejects declared COP values inconsistent with UVT x uvtValueCop', () => {
    const table = validTable();
    // 95 UVT at 46096 COP/UVT is 4379120; a wrong COP value must be caught.
    table.brackets[1]!.incomeLowerCop = '437912';
    const report = validateNormalizedTables([table]);
    expect(report.rejected).toHaveLength(1);
    expect(
      report.rejected[0]?.errors.some(e =>
        e.message.includes('inconsistent with') && e.message.includes('UVT'),
      ),
    ).toBe(true);
  });

  it('accepts exact derived COP values from the UVT column', () => {
    const table = validTable();
    table.brackets.forEach(b => {
      if (b.incomeLowerUvt !== null) b.incomeLowerCop = String(Number(b.incomeLowerUvt) * 46096);
      if (b.incomeUpperUvt !== null) b.incomeUpperCop = String(Number(b.incomeUpperUvt) * 46096);
    });
    const report = validateNormalizedTables([table]);
    expect(report.rejected).toHaveLength(0);
    expect(report.accepted).toHaveLength(1);
  });

  it('rejects concept minimum base COP inconsistent with UVT', () => {
    const base = validTable({ brackets: [] });
    base.concepts = [
      {
        conceptName: 'Honorarios y comisiones',
        conceptCode: null,
        filerType: 'declarante',
        minBaseUvt: '4',
        minBaseCop: '999999', // 4 x 46096 = 184384
        rate: '0.10',
        legalArticle: 'Artículo 388 E.T.',
        sourcePage: 2,
        sourceRow: '1',
        sourceEvidence: 'base 4 UVT tarifa 10%',
        rawText: null,
      },
    ];
    const report = validateNormalizedTables([base]);
    expect(report.rejected).toHaveLength(1);
    expect(report.rejected[0]?.errors.some(e => e.field.includes('minBaseCop'))).toBe(true);
  });
});

describe('isPublishableProposal', () => {
  const metadata = {
    tableType: 'retencion_salarios' as const,
    name: null,
    legalBasis: 'Artículo 383 Estatuto Tributario',
    decreeResolucion: null,
    taxYear: 2025,
    uvtValueCop: '46096',
    effectiveFrom: '2025-01-01' as string | null,
    effectiveTo: null,
  };

  function bracketRow(rate: string): Extract<ExtractionResult['records'][number], { kind: 'bracket' }> {
    return {
      kind: 'bracket',
      tableType: 'retencion_salarios',
      taxYear: 2025,
      filingStatus: null,
      incomeLowerUvt: '0',
      incomeUpperUvt: '95',
      incomeLowerCop: null,
      incomeUpperCop: null,
      marginalRate: rate,
      baseDeductionUvt: null,
      formulaText: null,
      sourcePage: 1,
      sourceRow: '1',
      sourceEvidence: 'Desde 0 hasta 95 UVT',
      rawText: '0 - 95 | 19%',
    };
  }

  it('accepts a proposal that normalization and validation can publish', () => {
    expect(isPublishableProposal({ metadata, records: [bracketRow('19%')] })).toBe(true);
  });

  it('rejects proposals with validation errors', () => {
    expect(isPublishableProposal({ metadata, records: [bracketRow('190%')] })).toBe(false);
  });

  it('rejects proposals with empty records', () => {
    expect(isPublishableProposal({ metadata, records: [] })).toBe(false);
  });

  it('rejects proposals whose numbers fail strict normalization', () => {
    // "0.175"-style ambiguous values now throw instead of coercing.
    const row = bracketRow('19%');
    row.incomeUpperUvt = '0.175';
    expect(isPublishableProposal({ metadata, records: [row] })).toBe(false);
  });
});
