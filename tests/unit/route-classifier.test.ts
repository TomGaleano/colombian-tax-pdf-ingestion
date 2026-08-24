import { describe, expect, it } from 'vitest';
import { classifyRoute } from '../../src/domain/services/route-classifier.service';
import type { DocumentProfile } from '../../src/domain/schemas/tax-record.schema';

function profile(overrides: Partial<DocumentProfile> = {}): DocumentProfile {
  return {
    documentId: '00000000-0000-0000-0000-000000000001',
    filename: 'test.pdf',
    sha256: 'a'.repeat(64),
    pageCount: 1,
    fileSizeBytes: 50_000,
    hasTextLayer: true,
    extractedTextChars: 3000,
    textCharsPerPage: [3000],
    printableTextRatio: 0.95,
    tableCandidates: 3,
    nativeParseConfidence: 0.9,
    requiresOcr: false,
    errors: [],
    ...overrides,
  };
}

describe('classifyRoute', () => {
  it('routes clean native documents to native', () => {
    const decision = classifyRoute(profile());
    expect(decision.route).toBe('native');
    expect(decision.confidence).toBeGreaterThan(0.8);
    expect(decision.reasons.join(' ')).toContain('native table parse confidence');
  });

  it('routes usable-but-messy text to text_llm when native parse is weak', () => {
    const decision = classifyRoute(profile({ nativeParseConfidence: 0.4 }));
    expect(decision.route).toBe('text_llm');
  });

  it('routes usable text without detected tables to text_llm', () => {
    const decision = classifyRoute(profile({ tableCandidates: 0 }));
    expect(decision.route).toBe('text_llm');
    expect(decision.reasons.join(' ')).toContain('no tabular structure');
  });

  it('routes image-only documents to vision_llm', () => {
    const decision = classifyRoute(
      profile({
        hasTextLayer: false,
        extractedTextChars: 0,
        textCharsPerPage: [0],
        printableTextRatio: 0,
        tableCandidates: 0,
        nativeParseConfidence: 0,
        requiresOcr: true,
      }),
    );
    expect(decision.route).toBe('vision_llm');
    expect(decision.reasons.join(' ')).toContain('no text layer');
  });

  it('routes garbled text layers (low printable ratio) to vision_llm', () => {
    const decision = classifyRoute(profile({ printableTextRatio: 0.3 }));
    expect(decision.route).toBe('vision_llm');
    expect(decision.reasons.join(' ')).toContain('printable character ratio');
  });

  it('routes very sparse text to vision_llm', () => {
    const decision = classifyRoute(profile({ extractedTextChars: 150, textCharsPerPage: [150] }));
    expect(decision.route).toBe('vision_llm');
  });

  it('routes unreadable documents to manual_review', () => {
    const decision = classifyRoute(profile({ pageCount: 0, errors: ['invalid pdf header'] }));
    expect(decision.route).toBe('manual_review');
    expect(decision.reasons[0]).toContain('could not be opened');
  });

  it('always records thresholds for explainability', () => {
    for (const candidate of [
      profile(),
      profile({ nativeParseConfidence: 0.2 }),
      profile({ hasTextLayer: false, extractedTextChars: 0, textCharsPerPage: [], printableTextRatio: 0 }),
    ]) {
      const decision = classifyRoute(candidate);
      expect(Object.keys(decision.thresholds)).toContain('minPrintableTextRatio');
      expect(decision.reasons.length).toBeGreaterThan(0);
    }
  });
});
