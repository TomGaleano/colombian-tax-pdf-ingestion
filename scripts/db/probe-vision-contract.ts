import { loadEnvFile } from '../../tests/setup-env.js';
loadEnvFile();
import { readFileSync } from 'node:fs';
import { profilePdf } from '../../src/infrastructure/pdf/pdf-profiler.js';
import { renderPdfPages, selectPagesForVision } from '../../src/infrastructure/pdf/pdf-renderer.js';
import { getExtractionAdapter } from '../../src/infrastructure/llm/extraction-adapter.js';
import { normalizeExtractionResults } from '../../src/domain/services/record-normalizer.service.js';
import { validateNormalizedTables } from '../../src/domain/services/tax-validation.service.js';
import { loadContract } from '../../tests/helpers/fixture-contracts.js';

const filename = process.argv[2] ?? '05-image-scan-degraded.pdf';
const bytes = readFileSync(`fixtures/pdf/${filename}`);
const profile = await profilePdf(bytes);
const pages = renderPdfPages(bytes, selectPagesForVision(profile.textCharsPerPage));
console.log(`rendered ${pages.length} page(s), b64 len ${pages[0]?.base64.length ?? 0}`);

const call = await getExtractionAdapter().extractFromImages({ pages });
console.log(`model: ${call.model.modelName}, records: ${call.result.records.length}`);

const { tables, normalizationErrors } = normalizeExtractionResults([call.result]);
console.log('normalizationErrors:', JSON.stringify(normalizationErrors));

for (const table of tables) {
  const report = validateNormalizedTables([table]);
  console.log('metadata:', JSON.stringify(table.metadata));
  console.log('brackets:', table.brackets.length, 'concepts:', table.concepts.length);
  for (const c of table.concepts) {
    console.log(`  ${c.conceptName} | ${c.filerType} | base=${c.minBaseUvt} | rate=${c.rate}`);
  }
  for (const b of table.brackets) {
    console.log(`  ${b.rangeOrder}: ${b.incomeLowerUvt ?? b.incomeLowerCop} -> ${b.incomeUpperUvt ?? b.incomeUpperCop} @ ${b.marginalRate}`);
  }
  console.log('errors:', JSON.stringify(report.rejected.flatMap(r => r.errors)).slice(0, 600));
  console.log('score:', report.score);

  const contract = loadContract(filename);
  const expected = contract.expectedRecords;
  console.log('--- contract vs actual ---');
  if (contract.metadata.tableType === 'retencion_por_concepto') {
    for (const exp of expected) {
      const match = table.concepts.find(
        c => c.conceptName.toLowerCase().includes((exp.conceptName ?? '').toLowerCase().slice(0, 8)) &&
             c.filerType === exp.filerType,
      );
      console.log(
        `${exp.conceptName}/${exp.filerType}: expected base=${exp.minBaseUvt} rate=${exp.rate} | actual base=${match?.minBaseUvt} rate=${match?.rate}`,
      );
    }
  } else {
    for (const exp of expected) {
      const match = table.brackets.find(
        b => (b.incomeLowerUvt ?? b.incomeLowerCop) === (exp.incomeLowerUvt ?? exp.incomeLowerCop),
      );
      console.log(
        `${exp.rowId}: expected ${exp.incomeLowerUvt ?? exp.incomeLowerCop} -> ${exp.incomeUpperUvt ?? exp.incomeUpperCop} @ ${exp.marginalRate} | actual ${match?.incomeLowerUvt ?? match?.incomeLowerCop} -> ${match?.incomeUpperUvt ?? match?.incomeUpperCop} @ ${match?.marginalRate}`,
      );
    }
  }
}
