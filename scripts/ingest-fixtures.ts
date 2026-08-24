/**
 * Ingests every fixture in the manifest through the in-process workflow.
 *
 * Usage:
 *   pnpm ingest:fixtures                       # all fixtures against APP_DATABASE_URL
 *   pnpm ingest:fixtures -- --fixture 01-native-clean.pdf
 *   BASE_URL=https://... API_KEY=... pnpm exec tsx scripts/ingest-fixtures.ts -- --remote
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadEnvFile } from '../tests/setup-env.js';

loadEnvFile();

const args = process.argv.slice(2);
const remote = args.includes('--remote');
const fixtureArgIndex = args.indexOf('--fixture');
const onlyFixture = fixtureArgIndex !== -1 ? (args[fixtureArgIndex + 1] ?? null) : null;

const manifest = JSON.parse(
  fs.readFileSync(path.resolve('fixtures/manifests/fixture-manifest.json'), 'utf8'),
) as { fixtures: Array<{ filename: string; expectedOutcome: string }> };

async function runInProcess(): Promise<void> {
  process.env.TEST_DATABASE_URL ??= process.env.APP_DATABASE_URL;
  if (!process.env.APP_DATABASE_URL) throw new Error('APP_DATABASE_URL is required');

  const { resetTestDatabase } = await import('../tests/helpers/reset-db.js');
  if (args.includes('--reset')) {
    await resetTestDatabase(process.env.APP_DATABASE_URL);
    console.log('[ingest] database reset (app schema recreated)');
  }

  const { mastra } = await import('../src/mastra/index.js');
  const workflow = mastra.getWorkflow('ingestTaxDocumentWorkflow');
  const db = await import('../src/infrastructure/database/app-db.js').then(m => m.createAppDb());
  const {
    createIngestionRun,
    getIngestionRunWithDocument,
  } = await import('../src/infrastructure/database/repositories/ingestion-run.repository.js');

  for (const entry of manifest.fixtures) {
    if (onlyFixture && entry.filename !== onlyFixture) continue;
    const run = await workflow.createRun();
    const ingestion = await createIngestionRun(db, null);
    const result = await run.start({
      inputData: { ingestionRunId: ingestion.id, documentReference: `fixture://${entry.filename}` },
    });

    if (result.status !== 'success') {
      console.log(`${entry.filename}: WORKFLOW ERROR`);
      continue;
    }
    const output = result.result as { status: string; selectedRoute: string | null; counts: { records: number; accepted: number } };
    console.log(
      `${entry.filename}: route=${output.selectedRoute} status=${output.status} accepted=${output.counts.accepted}/${output.counts.records}`,
    );
    void getIngestionRunWithDocument; // repository kept for parity with API status reads
  }
}

async function runRemote(): Promise<void> {
  const baseUrl = (process.env.BASE_URL ?? '').replace(/\/$/, '');
  const apiKey = process.env.API_KEY ?? process.env.INGESTION_API_KEY;
  if (!baseUrl || !apiKey) throw new Error('BASE_URL and API_KEY are required for --remote ingestion');

  for (const entry of manifest.fixtures) {
    if (onlyFixture && entry.filename !== onlyFixture) continue;
    const response = await fetch(`${baseUrl}/v1/ingestions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': apiKey },
      body: JSON.stringify({ documentReference: `fixture://${entry.filename}` }),
    });
    if (response.status !== 202) {
      console.log(`${entry.filename}: POST failed ${response.status} ${await response.text()}`);
      continue;
    }
    const { ingestionId } = (await response.json()) as { ingestionId: string };

    let status = 'queued';
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
      const poll = await fetch(`${baseUrl}/v1/ingestions/${ingestionId}`, {
        headers: { 'X-API-Key': apiKey },
      });
      const body = (await poll.json()) as { status: string };
      status = body.status;
      if (!['queued', 'running'].includes(status)) break;
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
    console.log(`${entry.filename}: ${status} (${ingestionId})`);
  }
}

if (remote) {
  await runRemote();
} else {
  await runInProcess();
}
process.exit(0);
