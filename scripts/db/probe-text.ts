import { readFileSync } from 'node:fs';
import { profilePdf } from '../../src/infrastructure/pdf/pdf-profiler.js';
const p = await profilePdf(readFileSync(process.argv[2] ?? 'fixtures/pdf/01-native-clean.pdf'));
console.log(JSON.stringify((p.pages[0] ?? []).map(i => i.text)));
