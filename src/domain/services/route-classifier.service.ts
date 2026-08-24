import type { DocumentProfile, RouteDecision } from '../schemas/tax-record.schema';
import { ROUTE_THRESHOLDS } from '../constants/taxonomy';
import type { ExtractionRoute } from '../constants/taxonomy';

/**
 * Deterministic route classifier. Never uses an LLM: routing must be
 * explainable from stored profile signals alone.
 */
export function classifyRoute(profile: DocumentProfile): RouteDecision {
  const reasons: string[] = [];
  const t = ROUTE_THRESHOLDS;

  const thresholds: Record<string, number> = {
    minTextCharsPerPage: t.minTextCharsPerPage,
    minPrintableTextRatio: t.minPrintableTextRatio,
    minNativeParseConfidence: t.minNativeParseConfidence,
  };

  if (profile.errors.length > 0 && profile.pageCount === 0) {
    return {
      route: 'manual_review',
      confidence: 0.99,
      thresholds,
      reasons: [
        `document could not be opened (${profile.errors[0] ?? 'unknown error'}); zero pages readable`,
      ],
    };
  }

  const avgCharsPerPage =
    profile.pageCount > 0 ? profile.extractedTextChars / profile.pageCount : 0;

  const textLayerUsable =
    profile.hasTextLayer &&
    avgCharsPerPage >= t.minTextCharsPerPage &&
    profile.printableTextRatio >= t.minPrintableTextRatio;

  if (!textLayerUsable) {
    if (!profile.hasTextLayer) {
      reasons.push('no text layer found (image-only document)');
    }
    if (avgCharsPerPage < t.minTextCharsPerPage) {
      reasons.push(
        `text density too low: ${avgCharsPerPage.toFixed(0)} chars/page < ${t.minTextCharsPerPage}`,
      );
    }
    if (profile.printableTextRatio < t.minPrintableTextRatio) {
      reasons.push(
        `printable character ratio ${(profile.printableTextRatio * 100).toFixed(0)}% < ${(
          t.minPrintableTextRatio * 100
        ).toFixed(0)}% (garbled or encoded text layer)`,
      );
    }

    // Image-only documents go to the vision path; quarantine happens after
    // extraction if vision confidence is insufficient.
    const route: ExtractionRoute = 'vision_llm';
    const confidence = confidenceFromMargins([
      margin(avgCharsPerPage / Math.max(t.minTextCharsPerPage, 1), true),
      margin(profile.printableTextRatio / t.minPrintableTextRatio, true),
    ]);
    return { route, confidence, thresholds, reasons };
  }

  reasons.push(
    `usable text layer: ${avgCharsPerPage.toFixed(0)} chars/page, printable ratio ${(
      profile.printableTextRatio * 100
    ).toFixed(0)}%`,
  );

  if (
    profile.nativeParseConfidence >= t.minNativeParseConfidence &&
    profile.tableCandidates > 0
  ) {
    return {
      route: 'native',
      confidence: clamp01(0.6 + 0.4 * profile.nativeParseConfidence),
      thresholds,
      reasons: [
        ...reasons,
        `native table parse confidence ${profile.nativeParseConfidence.toFixed(2)} >= ${t.minNativeParseConfidence} with ${profile.tableCandidates} table candidates`,
      ],
    };
  }

  if (profile.nativeParseConfidence >= t.minNativeParseConfidence && profile.tableCandidates === 0) {
    reasons.push('text usable but no tabular structure detected; falling back to LLM normalization');
  } else {
    reasons.push(
      `native table parse confidence ${profile.nativeParseConfidence.toFixed(2)} < ${t.minNativeParseConfidence}; using LLM normalization`,
    );
  }
  return {
    route: 'text_llm',
    confidence: clamp01(0.55 + 0.3 * profile.printableTextRatio),
    thresholds,
    reasons,
  };
}

function margin(value: number, higherIsBetter: boolean): number {
  return higherIsBetter ? value : 1 - value;
}

/** Confidence reflects distance from decision boundaries: far signals => high confidence. */
function confidenceFromMargins(margins: number[]): number {
  const weakest = Math.min(...margins);
  // 1.0 at >= 2x threshold, 0.5 exactly at threshold.
  return clamp01(Math.min(weakest, 2) / 2);
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}
