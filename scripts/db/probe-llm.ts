import { loadEnvFile } from '../../tests/setup-env.js';
loadEnvFile();
import { getExtractionAdapter } from '../../src/infrastructure/llm/extraction-adapter.js';

const adapter = getExtractionAdapter();
const sourceText = `RETENCION POR CONCEPTOS VIGENCIA 2025
Valor UVT $46.096 - Articulo 388 E.T.
Honorarios y comisiones | declarantes base 4 UVT tarifa 10% | no declarantes base 4 UVT 15%
Servicios | declarantes base 4 UVT 6% | no declarantes base 4 UVT 10%`;

try {
  const { result, model } = await adapter.extractFromText({ sourceText });
  console.log('MODEL:', model.modelName);
  console.log('METADATA:', JSON.stringify(result.metadata));
  console.log('RECORDS:', result.records.length);
  console.log('FIRST:', JSON.stringify(result.records[0]));
} catch (error) {
  console.log('FAILED:', (error as Error).message.slice(0, 400));
}
