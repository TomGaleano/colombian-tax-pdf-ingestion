/**
 * Deterministic Colombian number/percent normalization.
 *
 * Colombian convention uses "." as thousands separator and "," as decimal
 * separator (e.g. "1.700,00"). Sources also mix ISO decimals ("1700.00"),
 * currency symbols, non-breaking spaces, and percent suffixes.
 *
 * Corruption guard: ambiguous strings must NOT be silently coerced. A
 * dot-only "95.123" could be 95.123 (ISO decimal) or 95.123 (Colombian
 * thousands) and a comma-only "1,700" could be 1.7 or 1.700 — these throw
 * NumberNormalizationError instead of picking a plausible-looking answer.
 * The one context where ambiguity is resolvable is the annual UVT value
 * (always a 5-6 figure COP amount): normalizeUvtValueCop() applies it.
 */

const CURRENCY_AND_SPACE = /[$\u00A0\u202F\s]/g;

export class NumberNormalizationError extends Error {
  constructor(
    message: string,
    readonly rawValue: string,
  ) {
    super(message);
    this.name = 'NumberNormalizationError';
  }
}

/**
 * Unambiguous thousands grouping by commas: "1,700,000" (two or more groups;
 * a single group like "1,700" is ambiguous with a decimal comma).
 */
const COMMA_THOUSANDS = /^\d{1,3}(?:,\d{3}){2,}$/;
/**
 * Unambiguous decimal comma: "1700,5" / "1700,55" / "19,5".
 */
const COMMA_DECIMAL = /^\d+(?:,\d{1,2})$/;
/**
 * Unambiguous thousands grouping by dots (two or more groups):
 * "1.234.567", or "12.345.678,90" classes are handled by the comma+dot path.
 */
const DOT_THOUSANDS = /^\d{1,3}(?:\.\d{3}){2,}$/;
/** ISO decimal with a fractional part that is NOT exactly three digits. */
const DOT_DECIMAL = /^\d{4,}\.\d+$|^\d+(?:\.\d{1,2})$/;

function ambiguous(example: string): NumberNormalizationError {
  return new NumberNormalizationError(
    `ambiguous separator: "${example}" is neither an unambiguous Colombian number ` +
      `(thousands separated by "." or "," with groups of 3) nor an unambiguous ISO decimal ` +
      `(decimal separator with a 1-2 digit fraction); use an explicit comma decimal (1,7) or ` +
      `multi-group thousands (1.234.567) to disambiguate`,
    example,
  );
}

/** Parse a Colombian- or ISO-formatted numeric string into a JS number. */
export function parseColombianNumber(raw: string): number {
  let value = raw
    .trim()
    // Unit suffixes ("4 UVT", "27 COP") are tolerated in proposals.
    .replace(/\s*(?:UVT|COP)\s*$/i, '')
    .replace(CURRENCY_AND_SPACE, '');
  if (value.length === 0) {
    throw new NumberNormalizationError('empty numeric value', raw);
  }

  const hasComma = value.includes(',');
  const hasDot = value.includes('.');

  if (hasComma && hasDot) {
    // The rightmost separator is the decimal separator.
    if (value.lastIndexOf(',') > value.lastIndexOf('.')) {
      // Colombian: 1.234,56
      value = value.replace(/\./g, '').replace(',', '.');
    } else {
      // English-style thousands inside a Colombian source: 1,234.56
      value = value.replace(/,/g, '');
    }
  } else if (hasComma) {
    if (COMMA_THOUSANDS.test(value)) {
      // Thousands commas: 1,700,000
      value = value.replace(/,/g, '');
    } else if (COMMA_DECIMAL.test(value)) {
      // Decimal comma: 1700,5 or 1700,55
      value = value.replace(',', '.');
    } else {
      // "1,2,3", "1,700", "12,345": separator kind/intent cannot be inferred.
      throw ambiguous(raw);
    }
  } else if (hasDot) {
    if (DOT_THOUSANDS.test(value)) {
      // Unambiguous Colombian thousands: 1.234.567
      value = value.replace(/\./g, '');
    } else if (DOT_DECIMAL.test(value) || /^\d+\.\d{4,}$/.test(value)) {
      // ISO decimal: 1700.50, 1234.567, 0.102000 — no coercion needed.
    } else {
      // "95.123", "0.175", "123.456": could be thousands or a decimal ratio.
      throw ambiguous(raw);
    }
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new NumberNormalizationError(`not a finite number`, raw);
  }
  return parsed;
}

/**
 * Annual UVT value per COP (e.g. "46.096", "44.797", "123.456"). In this
 * context a single 3-digit dot group is always Colombian thousands (the UVT
 * value is a 5-6 figure integer COP amount); ambiguity between thousands and
 * ISO decimals does not exist here. Anything else delegates to the strict
 * parser.
 */
export function normalizeUvtValueCop(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const cleaned = trimmed
    .replace(/^\s*(?:COP)\s*/i, '')
    .replace(/\s*(?:UVT|COP)\s*$/i, '')
    .replace(CURRENCY_AND_SPACE, '');
  if (/^\d{1,3}(?:\.\d{3})+$/.test(cleaned)) {
    return toCanonicalDecimal(parseColombianNumber(cleaned.replace(/\./g, '')));
  }
  return toCanonicalDecimal(parseColombianNumber(trimmed));
}

/** Format a number as a canonical non-negative decimal string without exponent notation. */
export function toCanonicalDecimal(value: number): string {
  if (!Number.isFinite(value)) {
    throw new NumberNormalizationError('not a finite number', String(value));
  }
  if (value < 0) {
    throw new NumberNormalizationError('negative values are not valid tax bounds', String(value));
  }
  // Round to 6 dp to kill float noise, then strip trailing zeros.
  const rounded = Math.round(value * 1e6) / 1e6;
  return rounded.toFixed(6).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}

/** Normalize any accepted source numeric text into a canonical decimal string. */
export function normalizeDecimalText(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (/^(?:en\s+adelante|and\s+above|open[-\s]?ended)$/i.test(trimmed)) return null;
  return toCanonicalDecimal(parseColombianNumber(trimmed));
}

/**
 * Normalize a rate expressed either as a percentage ("19%", "19", "19,5") or an
 * already-decimal ratio ("0.19") into the internal decimal convention where
 * 19% -> "0.19".
 *
 * Rates never use thousands grouping: "0.175", "1.750" are ambiguous between
 * ratios and percentages, so ambiguous strings throw instead of coercing.
 */
export function normalizeRate(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const hasPercent = trimmed.includes('%');
  const value = parseColombianNumber(trimmed.replace('%', ''));
  const asRatio = hasPercent ? value / 100 : value;
  // Bare "19" style values in Colombian tables are percentages; ratios are <= 1.
  const finalRatio = !hasPercent && value > 1 ? value / 100 : asRatio;
  return toCanonicalDecimal(finalRatio);
}

/** Convert a UVT quantity into COP given the table's annual UVT value, rounded to 2dp. */
export function uvtToCop(uvtAmount: string | null, uvtValueCop: string | null): string | null {
  if (uvtAmount === null || uvtValueCop === null) return null;
  const uvt = parseColombianNumber(uvtAmount);
  const copPerUvt = parseColombianNumber(uvtValueCop);
  const result = Math.round(uvt * copPerUvt * 100) / 100;
  return toCanonicalDecimal(result);
}
