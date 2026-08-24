import { loadEnvFile } from '../../tests/setup-env.js';
loadEnvFile();
process.env.TEST_DATABASE_URL ??= 'postgresql://tax:tax@localhost:54329/colombian_tax';
process.env.APP_DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.MASTRA_DATABASE_URL = process.env.TEST_DATABASE_URL;
import { mastra } from '../../src/mastra/index.js';

const workflow = mastra.getWorkflow('ingestTaxDocumentWorkflow');
const run = await workflow.createRun();
const result = await run.start({
  inputData: { ingestionRunId: crypto.randomUUID(), documentReference: 'fixture://01-native-clean.pdf' },
});
console.log('status:', result.status);
if (result.status === 'failed') {
  let err = result.error as unknown;
  let depth = 0;
  while (err && depth < 5) {
    console.log(`--- level ${depth}:`, (err as Error).message?.slice(0, 300));
    err = (err as { cause?: unknown }).cause;
    depth++;
  }
}
