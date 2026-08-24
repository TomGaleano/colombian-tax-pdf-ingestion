/**
 * Deterministic Colombian number/percent normalization.
 *
 * Colombian convention uses "." as thousands separator and "," as decimal
 * separator (e.g. "1.700,00"). Sources also mix ISO decimals ("1700.00"),
 * currency symbols, non-breaking spaces, and percent suffixes.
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
    const parts = value.split(',');
    const lastPart = parts[parts.length - 1] ?? '';
    if (parts.length === 2 && lastPart.length <= 2) {
      // Decimal comma: 1700,5 or 1700,55
      value = value.replace(',', '.');
    } else {
      // Thousands commas: 1,700,000
      value = value.replace(/,/g, '');
    }
  } else if (hasDot && /^\d{1,3}\.\d{3}$/.test(value)) {
    // Dot-only with proper thousands grouping ("1.700", "44.797") reads as a
    // thousands separator in Colombian sources; true decimals use commas.
    value = value.replace('.', '');
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new NumberNormalizationError(`not a finite number`, raw);
  }
  return parsed;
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
