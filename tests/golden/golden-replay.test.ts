import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { resetTestDatabase } from '../helpers/reset-db.js';
import { closeAppDb, createAppDb } from '../../src/infrastructure/database/app-db.js';
import { mastra } from '../../src/mastra/index.js';
import { setExtractionAdapter } from '../../src/infrastructure/llm/extraction-adapter.js';
import type { ExtractionCallResult } from '../../src/infrastructure/llm/extraction-adapter.js';
import {
  assertTableMatchesContract,
  loadContract,
  loadPersistedTable,
} from '../helpers/fixture-contracts.js';

/**
 * Golden replay: every fixture is pushed through the in-process workflow with
 * recorded adapter outputs (no provider credentials required).
 *
 * Two layers of assertion:
 * 1. Canonical workflow summary vs fixtures/expected/<file>.result.json.
 * 2. Persisted active rows vs the seeded fixture contract
 *    (fixtures/expected/<file>.contract.json): every bracket/concept value the
 *    document displays must be exactly what the pipeline stores.
 *
 * RUN_LIVE_GOLDEN=true opts into re-running against real models instead of the
 * recorded snapshots; contract comparison then applies to live output too.
 */

const EXPECTED_DIR = path.resolve('fixtures/expected');
const manifest = JSON.parse(
  fs.readFileSync(path.resolve('fixtures/manifests/fixture-manifest.json'), 'utf8'),
) as {
  fixtures: Array<{
    filename: string;
    expectedRoute: string;
    expectedOutcome: string;
  }>;
};

const LIVE = process.env.RUN_LIVE_GOLDEN === 'true';

interface CanonicalResult {
  filename: string;
  selectedRoute: string;
  status: string;
  counts: { records: number; accepted: number; rejected: number };
  validationScore?: number | null;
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
  const output = result.result as unknown as CanonicalResult & Record<string, unknown>;
  return {
    filename,
    selectedRoute: output.selectedRoute,
    status: output.status,
    counts: output.counts,
    validationScore: (output.validationScore as number | null) ?? null,
  };
}

describe.sequential('golden fixture replay', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = await resetTestDatabase();
  });

  beforeEach(() => {
    // Never leak a mock from one fixture into the next.
    setExtractionAdapter(null);
  });

  afterAll(async () => {
    await closeAppDb();
    await pool.end();
    setExtractionAdapter(null);
  });

  for (const entry of manifest.fixtures) {
    it(`replays ${entry.filename} to route=${entry.expectedRoute} with contract-exact rows`, async () => {
      const contract = loadContract(entry.filename);
      const usesLlm = ['text_llm', 'vision_llm'].includes(entry.expectedRoute);

      if (usesLlm && !LIVE) {
        const snapshotPath = path.join(EXPECTED_DIR, `${entry.filename}.adapter.json`);
        expect(fs.existsSync(snapshotPath), `adapter recording for ${entry.filename}`).toBe(true);
        const snapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf8')) as {
          text?: ExtractionCallResult;
          images?: ExtractionCallResult;
        };
        // Replay always returns the recorded final attempt; the pipeline's
        // bounded retry then behaves identically to the recorded run.
        setExtractionAdapter({
          extractFromText: async () => {
            if (!snapshot.text) throw new Error(`no text recording for ${entry.filename}`);
            return snapshot.text;
          },
          extractFromImages: async () => {
            if (!snapshot.images) throw new Error(`no images recording for ${entry.filename}`);
            return snapshot.images;
          },
        });
      }

      const result = await runFixture(entry.filename);

      // 1. Route and terminal status from the manifest.
      expect(result.selectedRoute).toBe(entry.expectedRoute);
      if (entry.expectedOutcome === 'succeeded') {
        expect(result.status).toBe('succeeded');
      } else if (entry.expectedOutcome === 'manual_review') {
        expect(result.status).toBe('manual_review');
        expect(result.counts.accepted).toBe(0);
      } else if (entry.expectedOutcome === 'succeeded_or_manual_review_threshold') {
        expect(['succeeded', 'manual_review']).toContain(result.status);
      }

      // 2. Persisted rows must equal the seeded contract exactly.
      const persisted = await loadPersistedTable(createAppDb(), entry.filename);
      if (entry.expectedOutcome === 'manual_review') {
        expect((await persisted).table).toBeNull();
      } else {
        assertTableMatchesContract(contract, persisted.table);
      }

      // 3. Canonical summary comparison in mocked mode.
      const expectedPath = path.join(EXPECTED_DIR, `${entry.filename}.result.json`);
      if (!LIVE && fs.existsSync(expectedPath)) {
        const expected = JSON.parse(fs.readFileSync(expectedPath, 'utf8')) as CanonicalResult;
        const canonical = {
          filename: entry.filename,
          selectedRoute: result.selectedRoute,
          status: result.status,
          counts: result.counts,
          validationScore: result.validationScore ?? null,
        };
        expect(canonical).toEqual(expected);
      }
    }, 120_000);
  }
});
