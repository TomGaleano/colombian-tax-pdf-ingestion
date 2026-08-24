import { describe, expect, it } from 'vitest';
import {
  normalizeDecimalText,
  normalizeRate,
  normalizeUvtValueCop,
  parseColombianNumber,
  toCanonicalDecimal,
  uvtToCop,
  NumberNormalizationError,
} from '../../src/domain/services/number-normalization.service';

describe('parseColombianNumber', () => {
  it.each([
    ['1.700,00', 1700],
    ['1700,5', 1700.5],
    ['1700,55', 1700.55],
    ['1.234.567,89', 1234567.89],
    ['1,700.00', 1700],
    ['1,700,000', 1700000],
    ['1700.00', 1700],
    ['1234.567', 1234.567],
    ['0.19', 0.19],
    ['0.102000', 0.102],
    ['$ 1.700,00', 1700],
    ['\u00A01.700,00', 1700],
    ['0', 0],
    ['19', 19],
    ['4 UVT', 4],
    ['27 COP', 27],
  ])('parses %s -> %s', (raw, expected) => {
    expect(parseColombianNumber(raw)).toBe(expected);
  });

  it('rejects empty and non-numeric values', () => {
    expect(() => parseColombianNumber('')).toThrow(NumberNormalizationError);
    expect(() => parseColombianNumber('n/a')).toThrow(NumberNormalizationError);
  });

  // Regression: these inputs were previously coerced into plausible but wrong
  // numbers (95.123 -> 95123, 0.175 -> 175). Ambiguity must fail loudly.
  it.each(['95.123', '0.175', '44.797', '46.096', '123.456', '1.700'])(
    'rejects ambiguous dot-only grouping %s',
    raw => {
      expect(() => parseColombianNumber(raw)).toThrow(NumberNormalizationError);
      expect(() => parseColombianNumber(raw)).toThrow(/ambiguous separator/i);
    },
  );

  it.each(['1,2,3', '12,345', '1,700', '1,234,5'])(
    'rejects ambiguous comma-only grouping %s',
    raw => {
      expect(() => parseColombianNumber(raw)).toThrow(NumberNormalizationError);
    },
  );
});

describe('toCanonicalDecimal', () => {
  it('formats without exponent notation or trailing zeros', () => {
    expect(toCanonicalDecimal(1700)).toBe('1700');
    expect(toCanonicalDecimal(0.19)).toBe('0.19');
    expect(toCanonicalDecimal(1234567.89)).toBe('1234567.89');
    expect(toCanonicalDecimal(0.1 + 0.2)).toBe('0.3');
  });

  it('rejects negative values', () => {
    expect(() => toCanonicalDecimal(-1)).toThrow(NumberNormalizationError);
  });
});

describe('normalizeDecimalText', () => {
  it('converts Colombian formats to canonical decimals', () => {
    expect(normalizeDecimalText('1.700,00')).toBe('1700');
    expect(normalizeDecimalText(null)).toBeNull();
    expect(normalizeDecimalText('')).toBeNull();
    expect(normalizeDecimalText('en adelante')).toBeNull();
  });

  it('rejects ambiguous dot-only values instead of coercing', () => {
    expect(() => normalizeDecimalText('95.123')).toThrow(NumberNormalizationError);
  });
});

describe('normalizeUvtValueCop', () => {
  it('reads single dot-group values as Colombian thousands in UVT context', () => {
    // Annual UVT per COP is always a 5-6 figure integer amount; "46.096" is
    // unambiguous here even though parseColombianNumber rejects the shape.
    expect(normalizeUvtValueCop('46.096')).toBe('46096');
    expect(normalizeUvtValueCop('44.797')).toBe('44797');
    expect(normalizeUvtValueCop('COP $46.096')).toBe('46096');
  });

  it('delegates everything else to the strict parser', () => {
    expect(normalizeUvtValueCop('46096')).toBe('46096');
    expect(normalizeUvtValueCop(null)).toBeNull();
    expect(() => normalizeUvtValueCop('1,2,3')).toThrow(NumberNormalizationError);
  });
});

describe('normalizeRate', () => {
  it.each([
    ['19%', '0.19'],
    ['19 %', '0.19'],
    ['0,19', '0.19'],
    ['0.19', '0.19'],
    ['19', '0.19'],
    ['10%', '0.1'],
    ['7,5%', '0.075'],
    ['19,5%', '0.195'],
    ['10.5', '0.105'],
  ])('%s -> %s', (raw, expected) => {
    expect(normalizeRate(raw)).toBe(expected);
  });

  it('returns null for absent values', () => {
    expect(normalizeRate(null)).toBeNull();
  });

  // Regression: normalizeRate("0.175") used to yield "1.75" (a 17.5% rate
  // became 175%) because thousands-dot stripping fired on a decimal ratio.
  it('rejects ambiguous ratios instead of corrupting them', () => {
    expect(() => normalizeRate('0.175')).toThrow(NumberNormalizationError);
    expect(() => normalizeRate('0.125')).toThrow(NumberNormalizationError);
  });
});

describe('uvtToCop', () => {
  it('converts UVT quantities with the declared annual value', () => {
    // UVT 2025 = COP 46,096
    expect(uvtToCop('95', '46096')).toBe('4379120');
    expect(uvtToCop('1.240,5', '46096')).toBe('57182088');
  });

  it('handles fractional results with rounding to 2dp', () => {
    expect(uvtToCop('0.333333', '100')).toBe('33.33');
  });
});
