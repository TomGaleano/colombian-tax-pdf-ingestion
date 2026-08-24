import { readFileSync } from 'node:fs';
import { profilePdf } from '../../src/infrastructure/pdf/pdf-profiler.js';
import { extractTablesNatively } from '../../src/infrastructure/pdf/native-extractor.js';

const filename = process.argv[2] ?? '01-native-clean.pdf';
const bytes = readFileSync(`fixtures/pdf/${filename}`);
const profile = await profilePdf(bytes);
console.log(
  JSON.stringify(
    {
      pageCount: profile.pageCount,
      hasTextLayer: profile.hasTextLayer,
      chars: profile.extractedTextChars,
      printableRatio: profile.printableTextRatio,
      tableCandidates: profile.tableCandidates,
      nativeConfidence: profile.nativeParseConfidence,
    },
    null,
    1,
  ),
);
const native = extractTablesNatively({ pages: profile.pages });
console.log('notes:', native.notes);
if (native.results[0]) {
  console.log('metadata:', JSON.stringify(native.results[0].metadata));
  console.log('first record:', JSON.stringify(native.results[0].records[0], null, 1).slice(0, 400));
}
