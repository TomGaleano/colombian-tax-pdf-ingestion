import { loadEnvFile } from '../../tests/setup-env.js';
loadEnvFile();
import { readFileSync } from 'node:fs';
import { getExtractionAdapter } from '../../src/infrastructure/llm/extraction-adapter.js';
import { profilePdf } from '../../src/infrastructure/pdf/pdf-profiler.js';
import { renderPdfPages, selectPagesForVision } from '../../src/infrastructure/pdf/pdf-renderer.js';

const filename = process.argv[2] ?? '04-image-scan-clean.pdf';
const bytes = readFileSync(`fixtures/pdf/${filename}`);
const profile = await profilePdf(bytes);
const pages = renderPdfPages(bytes, selectPagesForVision(profile.textCharsPerPage));
console.log(`rendered ${pages.length} page(s), base64 length ${pages[0]?.base64.length ?? 0}`);

try {
  const { result, model } = await getExtractionAdapter().extractFromImages({ pages });
  console.log('MODEL:', model.modelName);
  console.log('METADATA:', JSON.stringify(result.metadata));
  console.log('RECORDS:', result.records.length);
  console.log('FIRST:', JSON.stringify(result.records[0]).slice(0, 300));
} catch (error) {
  console.log('VISION FAILED:', (error as Error).message.slice(0, 500));
}
