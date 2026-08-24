import { readFileSync } from 'node:fs';
import { profilePdf } from '../../src/infrastructure/pdf/pdf-profiler.js';
for (const f of ['01-native-clean', '02-native-messy', '03-text-extractable-irregular']) {
  const p = await profilePdf(readFileSync(`fixtures/pdf/${f}.pdf`));
  console.log(`${f}: chars=${p.extractedTextChars} perPage=[${p.textCharsPerPage}] ratio=${p.printableTextRatio} tables=${p.tableCandidates} native=${p.nativeParseConfidence}`);
}
