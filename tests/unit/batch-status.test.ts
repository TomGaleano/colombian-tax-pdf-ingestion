import { describe, expect, it } from 'vitest';
import { deriveBatchStatus } from '../../src/mastra/workflows/batch-ingest-documents.workflow.js';
import type { BatchItemResult } from '../../src/mastra/workflows/batch-ingest-documents.workflow.js';

function item(status: string): BatchItemResult {
  return {
    ingestionRunId: crypto.randomUUID(),
    status,
    selectedRoute: null,
    validationScore: null,
    counts: { records: 0, accepted: 0, rejected: 0 },
    reviewReasons: [],
    failureReason: status === 'failed' ? 'boom' : null,
  };
}

describe('deriveBatchStatus', () => {
  it('reports succeeded only when every item succeeded or landed partial-with-rows', () => {
    expect(deriveBatchStatus([item('succeeded'), item('succeeded')])).toBe('succeeded');
  });

  it('reports manual_review when any item needs review and none failed', () => {
    expect(deriveBatchStatus([item('succeeded'), item('manual_review')])).toBe('manual_review');
  });

  it('reports partial when some but not all items failed', () => {
    expect(deriveBatchStatus([item('succeeded'), item('failed')])).toBe('partial');
    expect(
      deriveBatchStatus([item('failed'), item('manual_review'), item('partial')]),
    ).toBe('partial');
  });

  it('reports failed when every single item failed', () => {
    expect(deriveBatchStatus([item('failed'), item('failed')])).toBe('failed');
  });
});
