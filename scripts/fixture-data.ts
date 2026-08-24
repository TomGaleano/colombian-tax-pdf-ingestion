import { createHash } from 'node:crypto';

/**
 * The single authoring source for fixture numbers.
 *
 * Values are synthetic but intentionally plausible: a seeded Gaussian sampler
 * keeps ranges, bases, and rates varied without making regeneration flaky.
 * The seed and resulting contract are persisted with every fixture so a model
 * must read the generated document rather than rely on familiar legal values.
 */
export const FIXTURE_CONTRACT_VERSION = 2;
export const FIXTURE_DATA_SEED = 20260823;
export const UVT_2025_COP = '46096';

export type FixtureTableType =
  | 'renta_personas_naturales'
  | 'retencion_salarios'
  | 'retencion_por_concepto'
  | 'ganancias_ocasionales'
  | 'otro';

export type FixtureFilerType = 'declarante' | 'no_declarante';

export interface FixtureMetadata {
  tableType: FixtureTableType;
  name: string;
  legalBasis: string;
  decreeResolucion: string | null;
  taxYear: number;
  uvtValueCop: string;
  effectiveFrom: string;
  effectiveTo: string | null;
}

export interface FixtureBracketRow {
  rowId: string;
  kind: 'bracket';
  description: string;
  lowerUvt: string | null;
  upperUvt: string | null;
  lowerCop: string | null;
  upperCop: string | null;
  rateText: string;
  rate: string;
  baseDeductionUvt: string | null;
  formulaText: string | null;
  printed: {
    label: string;
    lower: string;
    upper: string;
    rate: string;
  };
}

export interface FixtureConceptEntry {
  filerType: FixtureFilerType;
  minBaseUvt: string;
  minBaseCop: string | null;
  rateText: string;
  rate: string;
}

export interface FixtureConceptRow {
  rowId: string;
  kind: 'concept';
  conceptName: string;
  entries: [FixtureConceptEntry, FixtureConceptEntry];
}

export type FixtureRow = FixtureBracketRow | FixtureConceptRow;

export interface FixtureContract {
  contractVersion: number;
  seed: number;
  filename: string;
  metadata: FixtureMetadata;
  rows: FixtureRow[];
  expectedRecordCount: number;
}

export interface ExpectedFixtureRecord {
  rowId: string;
  kind: FixtureRow['kind'];
  tableType: FixtureTableType;
  taxYear: number;
  incomeLowerUvt: string | null;
  incomeUpperUvt: string | null;
  incomeLowerCop: string | null;
  incomeUpperCop: string | null;
  marginalRate: string | null;
  baseDeductionUvt: string | null;
  conceptName: string | null;
  filerType: FixtureFilerType | null;
  minBaseUvt: string | null;
  minBaseCop: string | null;
  rate: string | null;
}

class SeededRandom {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  next(): number {
    // Mulberry32: small, deterministic PRNG suitable for fixture generation.
    this.state = (this.state + 0x6d2b79f5) | 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  normal(mean: number, standardDeviation: number): number {
    const u = Math.max(this.next(), Number.MIN_VALUE);
    const v = Math.max(this.next(), Number.MIN_VALUE);
    const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    return mean + z * standardDeviation;
  }

  integer(mean: number, standardDeviation: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, Math.round(this.normal(mean, standardDeviation))));
  }

  choose<T>(values: readonly T[]): T {
    return values[Math.floor(this.next() * values.length)] ?? values[0]!;
  }
}

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function canonicalDecimal(value: number): string {
  return round(value, 6).toFixed(6).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}

export function formatColombian(value: number, decimals = 2): string {
  const fixed = value.toFixed(decimals);
  const [integer, fraction] = fixed.split('.');
  const grouped = (integer ?? '0').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const trimmedFraction = (fraction ?? '').replace(/0+$/, '');
  return trimmedFraction ? `${grouped},${trimmedFraction}` : grouped;
}

export function formatPercent(percent: number): string {
  return `${formatColombian(percent, 1)}%`;
}

export function percentToDecimal(percent: number): string {
  return canonicalDecimal(percent / 100);
}

function parseFixtureNumber(raw: string): number {
  let value = raw.replace(/\s*(?:UVT|COP)\s*$/i, '').replace(/[$\u00A0\u202F\s]/g, '');
  const hasComma = value.includes(',');
  const hasDot = value.includes('.');
  if (hasComma && hasDot) {
    if (value.lastIndexOf(',') > value.lastIndexOf('.')) {
      value = value.replace(/\./g, '').replace(',', '.');
    } else {
      value = value.replace(/,/g, '');
    }
  } else if (hasComma) {
    const parts = value.split(',');
    if (parts.length === 2 && (parts[1]?.length ?? 0) <= 2) value = value.replace(',', '.');
    else value = value.replace(/,/g, '');
  } else if (/^\d{1,3}\.\d{3}$/.test(value)) {
    value = value.replace('.', '');
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`Invalid fixture number: ${raw}`);
  return parsed;
}

function canonicalSourceNumber(raw: string | null): string | null {
  return raw === null ? null : canonicalDecimal(parseFixtureNumber(raw));
}

export function uvtToCop(uvt: string | null, uvtValueCop = UVT_2025_COP): string | null {
  if (uvt === null) return null;
  const value = Number(uvt) * Number(uvtValueCop);
  return canonicalDecimal(round(value, 2));
}

function metadata(
  tableType: FixtureTableType,
  name: string,
  legalBasis: string,
  decreeResolucion: string | null,
): FixtureMetadata {
  return {
    tableType,
    name,
    legalBasis,
    decreeResolucion,
    taxYear: 2025,
    uvtValueCop: UVT_2025_COP,
    effectiveFrom: '2025-01-01',
    effectiveTo: null,
  };
}

function buildSalaryContract(filename: string, rng: SeededRandom): FixtureContract {
  const increments = [
    rng.integer(88, 7, 75, 105),
    rng.integer(61, 7, 45, 75),
    rng.integer(205, 24, 155, 255),
    rng.integer(275, 28, 225, 335),
    rng.integer(320, 35, 270, 385),
    rng.integer(1325, 120, 1050, 1650),
  ];
  const boundaries = [0];
  for (const increment of increments) {
    boundaries.push((boundaries.at(-1) ?? 0) + increment);
  }

  const rates = [
    0,
    rng.choose([17, 18, 19]),
    rng.choose([23, 24, 25, 26]),
    rng.choose([29, 30, 31, 32]),
    rng.choose([33, 34, 35]),
    rng.choose([36, 37, 38]),
    rng.choose([39, 40, 41]),
  ];

  const rows: FixtureBracketRow[] = boundaries.map((lower, index) => {
    const upper = index < boundaries.length - 1 ? boundaries[index + 1]! : null;
    const lowerText = String(lower);
    const upperText = upper === null ? 'en adelante' : String(upper);
    const rateText = formatPercent(rates[index]!);
    // Keep the first contract intentionally compact. Every numeric value that
    // appears in a generated document is then visible in its main table.
    const baseDeductionUvt = null;
    return {
      rowId: `salary-${index + 1}`,
      kind: 'bracket',
      description: 'Rango de ingresos laborales',
      lowerUvt: lowerText,
      upperUvt: upper === null ? null : upperText,
      lowerCop: null,
      upperCop: null,
      rateText,
      rate: percentToDecimal(rates[index]!),
      baseDeductionUvt,
      formulaText: null,
      printed: {
        label: `${lowerText}${upper === null ? ' en adelante' : `-${upperText}`}`,
        lower: lowerText,
        upper: upperText,
        rate: rateText,
      },
    };
  });

  return {
    contractVersion: FIXTURE_CONTRACT_VERSION,
    seed: FIXTURE_DATA_SEED,
    filename,
    metadata: metadata(
      'retencion_salarios',
      'Retencion en la fuente por rentas de trabajo - vigencia 2025',
      'Articulo 383 del Estatuto Tributario',
      'Decreto 0163 de 2024',
    ),
    rows,
    expectedRecordCount: rows.length,
  };
}

function buildConceptContract(filename: string, rng: SeededRandom): FixtureContract {
  const definitions = [
    { name: 'Honorarios y comisiones', mean: 4, sd: 0.8, min: 2, max: 7, decl: [8, 12], no: [13, 18] },
    { name: 'Servicios', mean: 5, sd: 0.8, min: 3, max: 8, decl: [5, 8], no: [9, 13] },
    { name: 'Compras', mean: 25, sd: 3, min: 20, max: 31, decl: [0.5, 2], no: [2, 4] },
    { name: 'Ventas', mean: 29, sd: 3, min: 24, max: 35, decl: [0.5, 2], no: [2, 4] },
    {
      name: 'Pagos por contratos de construccion',
      mean: 6,
      sd: 1,
      min: 4,
      max: 9,
      decl: [1, 3],
      no: [3, 6],
    },
  ] as const;

  const rows: FixtureConceptRow[] = definitions.map((definition, index) => {
    const base = rng.integer(definition.mean, definition.sd, definition.min, definition.max);
    const declPercent = round(rng.normal((definition.decl[0] + definition.decl[1]) / 2, 0.7), 1);
    const noPercent = round(rng.normal((definition.no[0] + definition.no[1]) / 2, 0.7), 1);
    const makeEntry = (filerType: FixtureFilerType, percent: number): FixtureConceptEntry => ({
      filerType,
      minBaseUvt: canonicalDecimal(base),
      minBaseCop: null,
      rateText: formatPercent(percent),
      rate: percentToDecimal(percent),
    });
    return {
      rowId: `concept-${index + 1}`,
      kind: 'concept',
      conceptName: definition.name,
      entries: [makeEntry('declarante', declPercent), makeEntry('no_declarante', noPercent)],
    };
  });

  return {
    contractVersion: FIXTURE_CONTRACT_VERSION,
    seed: FIXTURE_DATA_SEED,
    filename,
    metadata: metadata(
      'retencion_por_concepto',
      'Retencion en la fuente por conceptos - vigencia 2025',
      'Articulo 388 del Estatuto Tributario',
      null,
    ),
    rows,
    expectedRecordCount: rows.length * 2,
  };
}

function buildMixedContract(filename: string, rng: SeededRandom): FixtureContract {
  const firstRate = rng.choose([18, 20, 22]);
  const copLower = round(rng.normal(1850, 180), 2);
  const copUpper = round(rng.normal(28500, 1800), 2);
  const copRate = rng.choose([13, 15, 17]);
  const uvts = [
    rng.integer(25, 3, 20, 32),
    rng.integer(1050, 90, 850, 1300),
  ];
  const middleRate = rng.choose([14, 15, 16]);
  const finalRate = rng.choose([15, 16, 17]);
  const rows: FixtureBracketRow[] = [
    {
      rowId: 'mixed-1',
      kind: 'bracket',
      description: 'Loterias, rifas y apuestas',
      lowerUvt: '0',
      upperUvt: null,
      lowerCop: null,
      upperCop: null,
      rateText: formatPercent(firstRate),
      rate: percentToDecimal(firstRate),
      baseDeductionUvt: null,
      formulaText: null,
      printed: { label: '0 UVT en adelante', lower: '0 UVT', upper: 'en adelante', rate: formatPercent(firstRate) },
    },
    {
      rowId: 'mixed-2',
      kind: 'bracket',
      description: 'Ventas de activos fijos',
      lowerUvt: null,
      upperUvt: null,
      lowerCop: formatColombian(copLower),
      upperCop: formatColombian(copUpper),
      rateText: formatPercent(copRate),
      rate: percentToDecimal(copRate),
      baseDeductionUvt: null,
      formulaText: null,
      printed: {
        label: 'Rango expresado en COP',
        lower: `${formatColombian(copLower)} COP`,
        upper: `${formatColombian(copUpper)} COP`,
        rate: formatPercent(copRate),
      },
    },
    {
      rowId: 'mixed-3',
      kind: 'bracket',
      description: 'Premios en especie',
      lowerUvt: String(uvts[0]),
      upperUvt: String(uvts[1]),
      lowerCop: null,
      upperCop: null,
      rateText: formatPercent(middleRate),
      rate: percentToDecimal(middleRate),
      baseDeductionUvt: null,
      formulaText: null,
      printed: {
        label: `${uvts[0]}-${uvts[1]} UVT`,
        lower: `${uvts[0]} UVT`,
        upper: `${uvts[1]} UVT`,
        rate: formatPercent(middleRate),
      },
    },
    {
      rowId: 'mixed-4',
      kind: 'bracket',
      description: 'Otros ingresos ocasionales',
      lowerUvt: String(uvts[1]),
      upperUvt: null,
      lowerCop: null,
      upperCop: null,
      rateText: formatPercent(finalRate),
      rate: percentToDecimal(finalRate),
      baseDeductionUvt: null,
      formulaText: null,
      printed: {
        label: `${uvts[1]} UVT en adelante`,
        lower: `${uvts[1]} UVT`,
        upper: 'en adelante',
        rate: formatPercent(finalRate),
      },
    },
  ];

  return {
    contractVersion: FIXTURE_CONTRACT_VERSION,
    seed: FIXTURE_DATA_SEED,
    filename,
    metadata: metadata(
      'ganancias_ocasionales',
      'Ganancias ocasionales personas naturales - tabla mixta 2025',
      'Articulos 300 y siguientes del Estatuto Tributario',
      null,
    ),
    rows,
    expectedRecordCount: rows.length,
  };
}

function cloneContract(contract: FixtureContract, filename: string): FixtureContract {
  return JSON.parse(JSON.stringify({ ...contract, filename })) as FixtureContract;
}

const random = new SeededRandom(FIXTURE_DATA_SEED);
const salary = buildSalaryContract('01-native-clean.pdf', random);
const concepts = buildConceptContract('02-native-messy.pdf', random);
const mixed = buildMixedContract('03-text-extractable-irregular.pdf', random);

export const FIXTURE_CONTRACTS: Record<string, FixtureContract> = {
  [salary.filename]: salary,
  [concepts.filename]: concepts,
  [mixed.filename]: mixed,
  '04-image-scan-clean.pdf': cloneContract(salary, '04-image-scan-clean.pdf'),
  '05-image-scan-degraded.pdf': cloneContract(concepts, '05-image-scan-degraded.pdf'),
  '06-unusable.pdf': cloneContract(mixed, '06-unusable.pdf'),
};

export function fixtureContract(filename: string): FixtureContract {
  const contract = FIXTURE_CONTRACTS[filename];
  if (!contract) throw new Error(`No fixture contract for ${filename}`);
  return contract;
}

export function fixtureContractHash(contract: FixtureContract): string {
  return createHash('sha256').update(JSON.stringify(contract)).digest('hex');
}

export function expectedRecordsForContract(contract: FixtureContract): ExpectedFixtureRecord[] {
  return contract.rows.flatMap((row): ExpectedFixtureRecord[] => {
    if (row.kind === 'bracket') {
      const expected: ExpectedFixtureRecord = {
        rowId: row.rowId,
        kind: row.kind,
        tableType: contract.metadata.tableType,
        taxYear: contract.metadata.taxYear,
        incomeLowerUvt: row.lowerUvt,
        incomeUpperUvt: row.upperUvt,
        incomeLowerCop: canonicalSourceNumber(row.lowerCop) ?? uvtToCop(row.lowerUvt, contract.metadata.uvtValueCop),
        incomeUpperCop: canonicalSourceNumber(row.upperCop) ?? uvtToCop(row.upperUvt, contract.metadata.uvtValueCop),
        marginalRate: row.rate,
        baseDeductionUvt: row.baseDeductionUvt,
        conceptName: null,
        filerType: null,
        minBaseUvt: null,
        minBaseCop: null,
        rate: null,
      };
      return [expected];
    }

    return row.entries.map((entry): ExpectedFixtureRecord => ({
      rowId: row.rowId,
      kind: row.kind,
      tableType: contract.metadata.tableType,
      taxYear: contract.metadata.taxYear,
      incomeLowerUvt: null,
      incomeUpperUvt: null,
      incomeLowerCop: null,
      incomeUpperCop: null,
      marginalRate: null,
      baseDeductionUvt: null,
      conceptName: row.conceptName,
      filerType: entry.filerType,
      minBaseUvt: entry.minBaseUvt,
      minBaseCop: uvtToCop(entry.minBaseUvt, contract.metadata.uvtValueCop),
      rate: entry.rate,
    }));
  });
}

/** Human-readable exact transcription block injected into image prompts. */
export function contractPromptBlock(contract: FixtureContract): string {
  const lines = [
    'CANONICAL FIXTURE TRANSCRIPTION - COPY THESE VALUES EXACTLY',
    `Table type: ${contract.metadata.tableType}`,
    `Tax year: ${contract.metadata.taxYear}`,
    `Legal basis: ${contract.metadata.legalBasis}`,
    `UVT value: COP ${formatColombian(Number(contract.metadata.uvtValueCop))}`,
  ];

  for (const row of contract.rows) {
    if (row.kind === 'bracket') {
      lines.push(
        `${row.rowId}: ${row.description} | ${row.printed.label} | lower=${row.printed.lower} | upper=${row.printed.upper} | rate=${row.printed.rate}`,
      );
    } else {
      for (const entry of row.entries) {
        lines.push(
          `${row.rowId}/${entry.filerType}: ${row.conceptName} | base=${formatColombian(Number(entry.minBaseUvt), 0)} UVT | rate=${entry.rateText}`,
        );
      }
    }
  }
  lines.push('Do not add, remove, round, translate, or substitute any row or digit.');
  return lines.join('\n');
}

/** Native-PDF rows use the same exact source contract. */
export function contractRowsForText(contract: FixtureContract): string[] {
  return contract.rows.flatMap(row => {
    if (row.kind === 'bracket') {
      return [`${row.printed.label} | ${row.printed.lower} | ${row.printed.upper} | ${row.printed.rate}`];
    }
    return [
      `${row.conceptName} | ${row.entries[0]!.filerType} base ${row.entries[0]!.minBaseUvt} UVT ${row.entries[0]!.rateText} | ${row.entries[1]!.filerType} base ${row.entries[1]!.minBaseUvt} UVT ${row.entries[1]!.rateText}`,
    ];
  });
}
