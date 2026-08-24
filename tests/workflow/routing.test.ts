import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { classifyRoute } from '../../src/domain/services/route-classifier.service.js';
import type { DocumentProfile } from '../../src/domain/schemas/tax-record.schema.js';

/**
 * Ties the deterministic classifier to the fixture matrix: each fixture's
 * profile signals must produce the manifest's expected route.
 */

const manifest = JSON.parse(
  fs.readFileSync(path.resolve('fixtures/manifests/fixture-manifest.json'), 'utf8'),
) as {
  fixtures: Array<{
    filename: string;
    expectedRoute: string;
    expectedOutcome: string;
  }>;
};

/** Profile signals observed for each checked-in fixture (via pdf profiling). */
const OBSERVED_SIGNALS: Record<string, Partial<DocumentProfile>> = {
  '01-native-clean.pdf': {
    hasTextLayer: true,
    extractedTextChars: 496,
    textCharsPerPage: [496],
    printableTextRatio: 1,
    tableCandidates: 1,
    nativeParseConfidence: 1,
    requiresOcr: false,
  },
  '02-native-messy.pdf': {
    hasTextLayer: true,
    extractedTextChars: 532,
    textCharsPerPage: [532],
    printableTextRatio: 1,
    tableCandidates: 1,
    nativeParseConfidence: 0,
    requiresOcr: false,
  },
  '03-text-extractable-irregular.pdf': {
    hasTextLayer: true,
    extractedTextChars: 600,
    textCharsPerPage: [600],
    printableTextRatio: 1,
    tableCandidates: 1,
    nativeParseConfidence: 0,
    requiresOcr: false,
  },
  '04-image-scan-clean.pdf': {
    hasTextLayer: false,
    extractedTextChars: 0,
    textCharsPerPage: [0],
    printableTextRatio: 0,
    tableCandidates: 0,
    nativeParseConfidence: 0,
    requiresOcr: true,
  },
  '05-image-scan-degraded.pdf': {
    hasTextLayer: false,
    extractedTextChars: 0,
    textCharsPerPage: [0],
    printableTextRatio: 0,
    tableCandidates: 0,
    nativeParseConfidence: 0,
    requiresOcr: true,
  },
  '06-unusable.pdf': {
    hasTextLayer: false,
    extractedTextChars: 0,
    textCharsPerPage: [0],
    printableTextRatio: 0,
    tableCandidates: 0,
    nativeParseConfidence: 0,
    requiresOcr: true,
  },
};

function profileFor(filename: string): DocumentProfile {
  return {
    documentId: crypto.randomUUID(),
    filename,
    sha256: 'a'.repeat(64),
    pageCount: 1,
    fileSizeBytes: 100_000,
    hasTextLayer: true,
    extractedTextChars: 500,
    textCharsPerPage: [500],
    printableTextRatio: 1,
    tableCandidates: 1,
    nativeParseConfidence: 1,
    requiresOcr: false,
    errors: [],
    ...OBSERVED_SIGNALS[filename],
  };
}

describe('route classifier matches the fixture matrix', () => {
  for (const entry of manifest.fixtures) {
    it(`${entry.filename} -> ${entry.expectedRoute}`, () => {
      const decision = classifyRoute(profileFor(entry.filename));
      expect(decision.route).toBe(entry.expectedRoute);
      expect(decision.reasons.length).toBeGreaterThan(0);
      expect(Object.keys(decision.thresholds).length).toBeGreaterThan(0);
    });
  }
});
