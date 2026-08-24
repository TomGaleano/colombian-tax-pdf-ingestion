import { readFileSync } from 'node:fs';
import { profilePdf } from '../../src/infrastructure/pdf/pdf-profiler.js';
import { classifyRoute } from '../../src/domain/services/route-classifier.service.js';

for (const f of ['01-native-clean', '02-native-messy', '03-text-extractable-irregular']) {
  const p = await profilePdf(readFileSync(`fixtures/pdf/${f}.pdf`));
  const decision = classifyRoute({
    documentId: 'x',
    filename: f,
    sha256: '0'.repeat(64),
    pageCount: p.pageCount,
    fileSizeBytes: p.fileSizeBytes,
    hasTextLayer: p.hasTextLayer,
    extractedTextChars: p.extractedTextChars,
    textCharsPerPage: p.textCharsPerPage,
    printableTextRatio: p.printableTextRatio,
    tableCandidates: p.tableCandidates,
    nativeParseConfidence: p.nativeParseConfidence,
    requiresOcr: p.requiresOcr,
    errors: p.errors,
  });
  console.log(f, '->', decision.route, `(conf ${decision.confidence.toFixed(2)}, tables ${p.tableCandidates}, native ${p.nativeParseConfidence})`);
}
