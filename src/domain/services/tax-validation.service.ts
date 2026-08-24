import type { ExtractionResult, NormalizedBracket, NormalizedTable } from '../schemas/tax-record.schema';
import { ROUTE_THRESHOLDS } from '../constants/taxonomy';
import { normalizeExtractionResults } from './record-normalizer.service';

export interface ValidationIssue {
  tableKey: string;
  severity: 'error' | 'warning';
  field: string;
  message: string;
}

export interface TableValidationOutcome {
  table: NormalizedTable;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

export interface ValidationReport {
  accepted: TableValidationOutcome[];
  rejected: Array<{ table: NormalizedTable; errors: ValidationIssue[] }>;
  /** 0..1 share of proposed records that passed all deterministic checks. */
  score: number;
  totalProposedRecords: number;
  totalAcceptedRecords: number;
}

const RATE_MAX_ERROR = 'rate must be between 0 and 1';
const OPEN_ENDED_ERROR = 'open-ended upper bound is only allowed on the last bracket';

/**
 * Table types that form a continuous progressive ladder of income ranges.
 * Other types (e.g. ganancias ocasionales, which lists per-concept flat
 * rates) may contain independent, non-adjacent ranges.
 */
const PROGRESSIVE_LADDER_TYPES: ReadonlySet<string> = new Set([
  'renta_personas_naturales',
  'retencion_salarios',
]);

/** Rounding tolerance for COP x UVT consistency (derived vs declared COP). */
const CONSISTENCY_TOLERANCE = (derived: number): number => Math.max(0.02, Math.abs(derived) * 1e-5);

function parseBound(value: string | null): number | null {
  return value === null || value === undefined ? null : Number(value);
}

function checkBoundPair(
  table: NormalizedTable,
  bracket: NormalizedBracket,
  lower: number | null,
  upper: number | null,
  columnLabel: string,
  errors: ValidationIssue[],
): void {
  if (lower !== null && !(lower >= 0)) {
    errors.push({
      tableKey: table.sourceKey,
      severity: 'error',
      field: `bracket[${bracket.rangeOrder}]`,
      message: `${columnLabel} lower bound must be non-negative`,
    });
  }
  if (upper !== null && !(upper >= 0)) {
    errors.push({
      tableKey: table.sourceKey,
      severity: 'error',
      field: `bracket[${bracket.rangeOrder}]`,
      message: `${columnLabel} upper bound must be non-negative`,
    });
  }
  if (lower !== null && upper !== null && lower > upper) {
    errors.push({
      tableKey: table.sourceKey,
      severity: 'error',
      field: `bracket[${bracket.rangeOrder}]`,
      message: `${columnLabel} lower bound ${lower} exceeds upper bound ${upper}`,
    });
  }
}

/** COP column must match the declared UVT value when both are present. */
function checkCopUvtConsistency(
  table: NormalizedTable,
  bracket: NormalizedBracket,
  uvt: number | null,
  cop: number | null,
  uvtValueCop: number | null,
  suffix: string,
  errors: ValidationIssue[],
): void {
  if (uvt === null || cop === null || uvtValueCop === null) return;
  const derived = Math.round(uvt * uvtValueCop * 100) / 100;
  // Derived values are rounded to 2dp; anything outside the rounding-tolerance
  // band is a genuine mismatch between declared COP and declared UVT.
  if (Math.abs(derived - cop) > CONSISTENCY_TOLERANCE(derived)) {
    errors.push({
      tableKey: table.sourceKey,
      severity: 'error',
      field: `bracket[${bracket.rangeOrder}]`,
      message: `${suffix} COP ${cop} inconsistent with ${uvt} UVT at UVT value ${uvtValueCop} (expected ${derived})`,
    });
  }
}

function checkSingleBracket(
  table: NormalizedTable,
  bracket: NormalizedBracket,
  errors: ValidationIssue[],
): void {
  const where = `bracket[${bracket.rangeOrder}]`;

  if (bracket.sourceEvidence.trim().length === 0 || !Number.isInteger(bracket.sourcePage)) {
    errors.push({
      tableKey: table.sourceKey,
      severity: 'error',
      field: `${where}.sourceEvidence`,
      message: 'provenance (sourcePage + sourceEvidence) is required for every record',
    });
  }

  // Bounds are validated on BOTH the UVT and the COP column: COP-only tables
  // (declared amounts without UVT figures) receive exactly the same protection.
  const lowerUvt = parseBound(bracket.incomeLowerUvt);
  const upperUvt = parseBound(bracket.incomeUpperUvt);
  const lowerCop = parseBound(bracket.incomeLowerCop);
  const upperCop = parseBound(bracket.incomeUpperCop);

  checkBoundPair(table, bracket, lowerUvt, upperUvt, 'UVT', errors);
  checkBoundPair(table, bracket, lowerCop, upperCop, 'COP', errors);

  if (bracket.marginalRate !== null) {
    const rate = Number(bracket.marginalRate);
    if (!(rate >= 0 && rate <= 1)) {
      errors.push({ tableKey: table.sourceKey, severity: 'error', field: `${where}.marginalRate`, message: RATE_MAX_ERROR });
    }
  }

  // Declared COP must be derivable from declared UVT when both are present.
  const uvtValueCop = parseBound(table.metadata.uvtValueCop) ?? null;
  checkCopUvtConsistency(table, bracket, lowerUvt, lowerCop, uvtValueCop, 'lower', errors);
  checkCopUvtConsistency(table, bracket, upperUvt, upperCop, uvtValueCop, 'upper', errors);
}

function checkBracketStructure(table: NormalizedTable, errors: ValidationIssue[]): void {
  const key = table.sourceKey;
  const isLadder = PROGRESSIVE_LADDER_TYPES.has(table.metadata.tableType);

  if (table.brackets.length === 0 && table.concepts.length === 0) {
    errors.push({
      tableKey: key,
      severity: 'error',
      field: 'records',
      message: 'table contains no records',
    });
    return;
  }

  const sorted = [...table.brackets].sort((a, b) => a.rangeOrder - b.rangeOrder);

  sorted.forEach((bracket, index) => {
    checkSingleBracket(table, bracket, errors);

    const upperUvt = parseBound(bracket.incomeUpperUvt);
    const lowerUvt = parseBound(bracket.incomeLowerUvt);
    const upperCop = parseBound(bracket.incomeUpperCop);
    const lowerCop = parseBound(bracket.incomeLowerCop);

    // An open-ended bracket is only valid as the final bracket of a ladder.
    if (isLadder && upperUvt === null && upperCop === null && index < sorted.length - 1) {
      errors.push({ tableKey: key, severity: 'error', field: `bracket[${bracket.rangeOrder}]`, message: OPEN_ENDED_ERROR });
    }

    // Ladder requirements: contiguous ranges, no overlap, complete rates.
    if (!isLadder) return;
    if (bracket.marginalRate === null) {
      errors.push({
        tableKey: key,
        severity: 'error',
        field: `bracket[${bracket.rangeOrder}].marginalRate`,
        message: 'ladder bracket must carry a marginal rate',
      });
    }

    const prev = index > 0 ? sorted[index - 1] : undefined;
    if (!prev) return;
    const prevUpperUvt = parseBound(prev.incomeUpperUvt);
    const prevUpperCop = parseBound(prev.incomeUpperCop);

    // Ladders chain on UVT when available, otherwise on COP (COP-only tables
    // must still be contiguous and non-overlapping).
    const usesUvt = prevUpperUvt !== null || lowerUvt !== null;
    const prevUpper = usesUvt ? prevUpperUvt : prevUpperCop;
    const currentLower = usesUvt ? lowerUvt : lowerCop;
    if (prevUpper !== null && currentLower !== null) {
      if (Math.abs(prevUpper - currentLower) > 1e-9) {
        errors.push({
          tableKey: key,
          severity: 'error',
          field: `bracket[${bracket.rangeOrder}]`,
          message: `ladder not contiguous: previous upper ${prevUpper} != current lower ${currentLower}`,
        });
      }
    }
  });

  // COP values require a declared UVT value to be reproducible.
  const hasCop = table.brackets.some(b => b.incomeLowerCop !== null || b.incomeUpperCop !== null);
  const hasConceptCop = table.concepts.some(c => c.minBaseCop !== null);
  if ((hasCop || hasConceptCop) && table.metadata.uvtValueCop === null) {
    errors.push({
      tableKey: key,
      severity: 'error',
      field: 'uvtValueCop',
      message: 'COP values are present but no annual UVT value was declared',
    });
  }
}

function checkConcepts(table: NormalizedTable, errors: ValidationIssue[], warnings: ValidationIssue[]): void {
  const seen = new Set<string>();
  const uvtValueCop = parseBound(table.metadata.uvtValueCop) ?? null;
  for (const concept of table.concepts) {
    const identity = `${concept.conceptName.toLowerCase()}|${concept.filerType ?? 'any'}`;
    if (seen.has(identity)) {
      errors.push({
        tableKey: table.sourceKey,
        severity: 'error',
        field: 'conceptName',
        message: `duplicate concept "${concept.conceptName}" for filer type "${concept.filerType ?? 'any'}"`,
      });
    }
    seen.add(identity);

    if (concept.rate !== null) {
      const rate = Number(concept.rate);
      if (!(rate >= 0 && rate <= 1)) {
        errors.push({
          tableKey: table.sourceKey,
          severity: 'error',
          field: `${concept.conceptName}.rate`,
          message: RATE_MAX_ERROR,
        });
      }
    }
    if (concept.minBaseUvt !== null && Number(concept.minBaseUvt) < 0) {
      errors.push({
        tableKey: table.sourceKey,
        severity: 'error',
        field: `${concept.conceptName}.minBaseUvt`,
        message: 'minimum base must be non-negative',
      });
    }
    if (concept.minBaseCop !== null && Number(concept.minBaseCop) < 0) {
      errors.push({
        tableKey: table.sourceKey,
        severity: 'error',
        field: `${concept.conceptName}.minBaseCop`,
        message: 'minimum base must be non-negative',
      });
    }
    // Declared COP must be reproducible from UVT when both are present.
    if (concept.minBaseUvt !== null && concept.minBaseCop !== null && uvtValueCop !== null) {
      const derived = Math.round(Number(concept.minBaseUvt) * uvtValueCop * 100) / 100;
      if (Math.abs(derived - Number(concept.minBaseCop)) > CONSISTENCY_TOLERANCE(derived)) {
        errors.push({
          tableKey: table.sourceKey,
          severity: 'error',
          field: `${concept.conceptName}.minBaseCop`,
          message: `minimum base COP ${concept.minBaseCop} inconsistent with ${concept.minBaseUvt} UVT at UVT value ${uvtValueCop} (expected ${derived})`,
        });
      }
    }
    if (!concept.sourceEvidence.trim()) {
      errors.push({
        tableKey: table.sourceKey,
        severity: 'error',
        field: `${concept.conceptName}.sourceEvidence`,
        message: 'provenance evidence is required',
      });
    }
    if (concept.filerType === null) {
      warnings.push({
        tableKey: table.sourceKey,
        severity: 'warning',
        field: `${concept.conceptName}.filerType`,
        message: 'filer type missing; defaulted to null',
      });
    }
  }
}

function checkTableMetadata(table: NormalizedTable, errors: ValidationIssue[]): void {
  const meta = table.metadata;
  if (!meta.legalBasis) {
    errors.push({
      tableKey: table.sourceKey,
      severity: 'error',
      field: 'legalBasis',
      message: 'legal basis (Estatuto Tributario article / decree) is required',
    });
  }
  if (meta.taxYear === null) {
    errors.push({
      tableKey: table.sourceKey,
      severity: 'error',
      field: 'taxYear',
      message: 'taxable year is required',
    });
  }
}

/**
 * Authoritative deterministic validation. Models cannot bypass these checks:
 * any error rejects the whole table (no partial publication of unvalidated rows).
 */
export function validateNormalizedTables(tables: NormalizedTable[]): ValidationReport {
  const accepted: TableValidationOutcome[] = [];
  const rejected: ValidationReport['rejected'] = [];
  let totalProposedRecords = 0;
  let totalAcceptedRecords = 0;

  for (const table of tables) {
    const errors: ValidationIssue[] = [];
    const warnings: ValidationIssue[] = [];

    checkTableMetadata(table, errors);
    checkBracketStructure(table, errors);
    checkConcepts(table, errors, warnings);

    const proposed = table.brackets.length + table.concepts.length;
    totalProposedRecords += proposed;

    if (errors.length > 0) {
      rejected.push({ table, errors });
    } else {
      accepted.push({ table, errors, warnings });
      totalAcceptedRecords += proposed;
    }
  }

  const score =
    totalProposedRecords === 0 ? 0 : Math.round((totalAcceptedRecords / totalProposedRecords) * 1e4) / 1e4;

  return { accepted, rejected, score, totalProposedRecords, totalAcceptedRecords };
}

/** Final publish gate: documents below this confidence go to manual review. */
export function meetsPublishThreshold(score: number): boolean {
  return score >= ROUTE_THRESHOLDS.minValidationScore;
}

/**
 * Fast pre-check used by extraction steps for bounded retries: a proposal is
 * retry-worthy when deterministic normalization+validation cannot accept it.
 * This never replaces the authoritative pipeline gate — it only decides
 * whether one more extraction attempt is worth spending.
 */
export function isPublishableProposal(result: ExtractionResult): boolean {
  const { tables, normalizationErrors } = normalizeExtractionResults([result]);
  if (normalizationErrors.length > 0) return false;
  const report = validateNormalizedTables(tables);
  return report.accepted.length > 0 && report.rejected.length === 0;
}
