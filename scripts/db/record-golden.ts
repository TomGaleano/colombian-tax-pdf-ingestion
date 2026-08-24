/**
 * Runs every fixture through the in-process workflow against a fresh local
 * database and writes canonical expected outputs to fixtures/expected/.
 *
 * Requires RUN_LIVE_GOLDEN=true: LLM-routed fixtures then use real models and
 * their proposals are recorded as adapter snapshots for CI replay. Without the
 * flag existing recordings are reused (pure replay, no network).
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadEnvFile } from '../../tests/setup-env.js';

loadEnvFile();
process.env.TEST_DATABASE_URL ??= 'postgresql://tax:tax@localhost:54329/colombian_tax';
process.env.APP_DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.MASTRA_DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.INGESTION_API_KEY ??= 'dev-local-ingestion-key';

const { resetTestDatabase } = await import('../../tests/helpers/reset-db.js');
const { mastra } = await import('../../src/mastra/index.js');
const {
  getExtractionAdapter,
  setExtractionAdapter,
} = await import('../../src/infrastructure/llm/extraction-adapter.js');
import type { ExtractionCallResult } from '../../src/infrastructure/llm/extraction-adapter.js';

const manifestPath = path.resolve('fixtures/manifests/fixture-manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
  fixtures: Array<{
    filename: string;
    expectedRoute: string;
    expectedOutcome: string;
    goldenExpectations: string;
  }>;
};

const EXPECTED_DIR = path.resolve('fixtures/expected');
fs.mkdirSync(EXPECTED_DIR, { recursive: true });

const LIVE = process.env.RUN_LIVE_GOLDEN === 'true';
if (!LIVE) {
  console.log('[golden] RUN_LIVE_GOLDEN=true is required to (re-)record; exiting.');
  process.exit(0);
}
console.log('[golden] mode: LIVE (recording real model output)');

interface Recording {
  lastText?: ExtractionCallResult;
  lastImages?: ExtractionCallResult;
}

function recordingAdapter(recording: Recording) {
  const inner = getExtractionAdapter();
  return {
    extractFromText: async (input: { sourceText: string }) => {
      const call = await inner.extractFromText(input);
      // Keep the LAST call: extraction steps may spend a bounded retry, and
      // the final attempt is what the pipeline actually consumes.
      recording.lastText = call;
      return call;
    },
    extractFromImages: async (input: Parameters<ReturnType<typeof getExtractionAdapter>['extractFromImages']>[0]) => {
      const call = await inner.extractFromImages(input);
      recording.lastImages = call;
      return call;
    },
  };
}

async function runFixture(filename: string): Promise<{
  status: string;
  route: string | null;
  output: { counts: { records: number; accepted: number; rejected: number }; validationScore: number | null };
}> {
  const workflow = mastra.getWorkflow('ingestTaxDocumentWorkflow');
  const run = await workflow.createRun();
  const result = await run.start({
    inputData: {
      ingestionRunId: crypto.randomUUID(),
      documentReference: `fixture://${filename}`,
    },
  });
  if (result.status !== 'success') {
    throw new Error(`workflow failed: ${String((result as { error?: Error }).error?.message).slice(0, 300)}`);
  }
  const output = result.result as {
    status: string;
    selectedRoute: string | null;
    counts: { records: number; accepted: number; rejected: number };
    validationScore: number | null;
  };
  return { status: output.status, route: output.selectedRoute, output };
}

async function main() {
  await resetTestDatabase();

  for (const entry of manifest.fixtures) {
    const recording: Recording = {};
    const usesLlm = ['text_llm', 'vision_llm'].includes(entry.expectedRoute);

    if (usesLlm && LIVE) {
      setExtractionAdapter(recordingAdapter(recording));
    }

    try {
      const { status, route, output } = await runFixture(entry.filename);
      console.log(`${entry.filename}: route=${route} status=${status}`);

      fs.writeFileSync(
        path.join(EXPECTED_DIR, `${entry.filename}.result.json`),
        JSON.stringify(
          {
            filename: entry.filename,
            selectedRoute: route,
            status,
            counts: output.counts,
            validationScore: output.validationScore,
          },
          null,
          2,
        ) + '\n',
      );

      if (usesLlm && (recording.lastText || recording.lastImages)) {
        fs.writeFileSync(
          path.join(EXPECTED_DIR, `${entry.filename}.adapter.json`),
          JSON.stringify({ text: recording.lastText ?? null, images: recording.lastImages ?? null }, null, 2),
        );
      }
    } catch (error) {
      console.log(`${entry.filename}: ERROR ${(error as Error).message.slice(0, 200)}`);
    } finally {
      setExtractionAdapter(null);
    }
  }

  console.log('[golden] done.');
  process.exit(0);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
