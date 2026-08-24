import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { resetTestDatabase } from '../helpers/reset-db.js';
import { closeAppDb, createAppDb } from '../../src/infrastructure/database/app-db.js';
import { mastra } from '../../src/mastra/index.js';
import { getEnv } from '../../src/config/env.js';
import {
  assertTableMatchesContract,
  loadContract,
  loadPersistedTable,
} from '../helpers/fixture-contracts.js';

/**
 * Opt-in live end-to-end verification of the fixture contracts.
 *
 * RUN_LIVE_E2E=true runs the REAL extraction models (opencode-go) against the
 * ACTUAL checked-in PDFs and asserts that every seeded number printed in a
 * fixture is what the models report and what the pipeline persists:
 *
 * - 02/03 (text_llm): real text extraction from the real PDF text layer.
 * - 04/05 (vision_llm): real vision extraction from the rendered page images
 *   (the gpt-image-2 photorealistic scans).
 * - 06: must quarantine (manual_review, zero published rows).
 *
 * Skipped entirely unless RUN_LIVE_E2E=true, so mandatory local test paths
 * never call a model (AGENTS.md rule 6).
 */

const RUN_LIVE = process.env.RUN_LIVE_E2E === 'true';

interface CanonicalResult {
  status: string;
  selectedRoute: string | null;
  counts: { records: number; accepted: number; rejected: number };
  modelName: string | null;
}

async function runFixture(filename: string): Promise<CanonicalResult> {
  const workflow = mastra.getWorkflow('ingestTaxDocumentWorkflow');
  const run = await workflow.createRun();
  const result = await run.start({
    inputData: { ingestionRunId: crypto.randomUUID(), documentReference: `fixture://${filename}` },
  });
  if (result.status !== 'success') {
    throw new Error(`workflow failed for ${filename}`);
  }
  return result.result as unknown as CanonicalResult;
}

describe.skipIf(!RUN_LIVE)('live fixture contract E2E', () => {
  let pool: Pool;

  beforeAll(async () => {
    if (!getEnv().OPENCODE_API_KEY) {
      throw new Error('RUN_LIVE_E2E=true requires OPENCODE_API_KEY');
    }
    pool = await resetTestDatabase();
  });

  afterAll(async () => {
    await closeAppDb();
    await pool.end();
  });

  it('02-native-messy: text model reports every seeded concept value', async () => {
    const contract = loadContract('02-native-messy.pdf');
    const result = await runFixture('02-native-messy.pdf');
    expect(result.selectedRoute).toBe('text_llm');
    expect(result.status).toBe('succeeded');
    expect(result.counts.accepted).toBe(contract.expectedRecordCount);
    assertTableMatchesContract(contract, (await loadPersistedTable(createAppDb(), '02-native-messy.pdf')).table);
  }, 300_000);

  it('03-text-extractable-irregular: text model reports every seeded bracket value', async () => {
    const contract = loadContract('03-text-extractable-irregular.pdf');
    const result = await runFixture('03-text-extractable-irregular.pdf');
    expect(result.selectedRoute).toBe('text_llm');
    expect(result.status).toBe('succeeded');
    expect(result.counts.accepted).toBe(contract.expectedRecordCount);
    assertTableMatchesContract(contract, (await loadPersistedTable(createAppDb(), '03-text-extractable-irregular.pdf')).table);
  }, 300_000);

  it('04-image-scan-clean: vision model reads the gpt-image-2 table exactly', async () => {
    const contract = loadContract('04-image-scan-clean.pdf');
    const result = await runFixture('04-image-scan-clean.pdf');
    expect(result.selectedRoute).toBe('vision_llm');
    expect(result.status).toBe('succeeded');
    expect(result.counts.accepted).toBe(contract.expectedRecordCount);
    assertTableMatchesContract(contract, (await loadPersistedTable(createAppDb(), '04-image-scan-clean.pdf')).table);
  }, 300_000);

  it('05-image-scan-degraded: vision model survives degradation with exact values', async () => {
    const contract = loadContract('05-image-scan-degraded.pdf');
    const result = await runFixture('05-image-scan-degraded.pdf');
    expect(result.selectedRoute).toBe('vision_llm');
    expect(result.status).toBe('succeeded');
    expect(result.counts.accepted).toBe(contract.expectedRecordCount);
    assertTableMatchesContract(contract, (await loadPersistedTable(createAppDb(), '05-image-scan-degraded.pdf')).table);
  }, 300_000);

  it('06-unusable: quarantines without publishing any row', async () => {
    const result = await runFixture('06-unusable.pdf');
    expect(result.selectedRoute).toBe('vision_llm');
    expect(result.status).toBe('manual_review');
    expect(result.counts.accepted).toBe(0);
    expect((await loadPersistedTable(createAppDb(), '06-unusable.pdf')).table).toBeNull();
  }, 300_000);
});
