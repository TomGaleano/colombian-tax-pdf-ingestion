import type { ExtractionResult, NormalizedTable } from '../schemas/tax-record.schema';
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

/**
 * Table types that form a continuous progressive ladder of income ranges.
 * Other types (e.g. ganancias ocasionales, which lists per-concept flat
 * rates) may contain independent, non-adjacent ranges.
 */
const PROGRESSIVE_LADDER_TYPES: ReadonlySet<string> = new Set([
  'renta_personas_naturales',
  'retencion_salarios',
]);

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
    const where = `bracket[${bracket.rangeOrder}]`;

    if (bracket.sourceEvidence.trim().length === 0 || !Number.isInteger(bracket.sourcePage)) {
      errors.push({
        tableKey: key,
        severity: 'error',
        field: `${where}.sourceEvidence`,
        message: 'provenance (sourcePage + sourceEvidence) is required for every record',
      });
    }

    const lower = bracket.incomeLowerUvt ? Number(bracket.incomeLowerUvt) : null;
    const upper = bracket.incomeUpperUvt ? Number(bracket.incomeUpperUvt) : null;

    if (lower !== null && lower < 0) {
      errors.push({ tableKey: key, severity: 'error', field: where, message: 'lower bound must be non-negative' });
    }
    if (upper !== null && lower !== null && lower > upper) {
      errors.push({
        tableKey: key,
        severity: 'error',
        field: where,
        message: `lower bound ${lower} exceeds upper bound ${upper}`,
      });
    }
    // An open-ended bracket is only valid as the final bracket of a ladder.
    if (isLadder && upper === null && index < sorted.length - 1) {
      errors.push({
        tableKey: key,
        severity: 'error',
        field: where,
        message: 'open-ended upper bound is only allowed on the last bracket',
      });
    }

    if (bracket.marginalRate !== null) {
      const rate = Number(bracket.marginalRate);
      if (!(rate >= 0 && rate <= 1)) {
        errors.push({ tableKey: key, severity: 'error', field: `${where}.marginalRate`, message: RATE_MAX_ERROR });
      }
    }

    // Overlap with previous bracket applies to progressive ladders only.
    if (!isLadder) return;
    const prev = index > 0 ? sorted[index - 1] : undefined;
    if (prev) {
      const prevUpper = prev.incomeUpperUvt ? Number(prev.incomeUpperUvt) : null;
      if (prevUpper !== null && lower !== null && lower < prevUpper) {
        errors.push({
          tableKey: key,
          severity: 'error',
          field: where,
          message: `overlaps previous bracket (lower ${lower} < previous upper ${prevUpper})`,
        });
      }
    }
  });

  // COP/UVT consistency requires a declared UVT value.
  const hasCop = table.brackets.some(b => b.incomeLowerCop !== null || b.incomeUpperCop !== null);
  if (hasCop && table.metadata.uvtValueCop === null) {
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
