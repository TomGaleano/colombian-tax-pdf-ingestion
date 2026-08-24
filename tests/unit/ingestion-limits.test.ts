import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  IngestionBatchConcurrencyExceededError,
  IngestionConcurrencyExceededError,
  IngestionRateLimitExceededError,
  allowRateLimitedRequest,
  assertBatchWithinCapacity,
  assertQueueHasCapacity,
  assertWithinRateLimit,
  clampBatchConcurrency,
  createRateLimitState,
  resetIngestionRateState,
} from '../../src/mastra/ingestion-limits';

describe('allowRateLimitedRequest', () => {
  it('allows up to the window maximum then refuses until the window rolls', () => {
    const state = createRateLimitState(3, 60);
    const t0 = 1_000_000;
    expect(allowRateLimitedRequest(state, 'key-a', t0)).toBe(true);
    expect(allowRateLimitedRequest(state, 'key-a', t0 + 1)).toBe(true);
    expect(allowRateLimitedRequest(state, 'key-a', t0 + 2)).toBe(true);
    expect(allowRateLimitedRequest(state, 'key-a', t0 + 3)).toBe(false);

    // A fresh window admits again.
    expect(allowRateLimitedRequest(state, 'key-a', t0 + 60_000)).toBe(true);
  });

  it('tracks keys independently', () => {
    const state = createRateLimitState(1, 60);
    const t0 = 1_000_000;
    expect(allowRateLimitedRequest(state, 'key-a', t0)).toBe(true);
    expect(allowRateLimitedRequest(state, 'key-b', t0)).toBe(true);
    expect(allowRateLimitedRequest(state, 'key-a', t0 + 1)).toBe(false);
  });
});

describe('assertWithinRateLimit', () => {
  beforeEach(() => {
    process.env.INGESTION_RATE_LIMIT = '1';
    resetIngestionRateState();
  });

  afterEach(() => {
    delete process.env.INGESTION_RATE_LIMIT;
    resetIngestionRateState();
  });

  it('throws a 429 error once the key exceeds its budget', () => {
    assertWithinRateLimit('same-key', 1);
    expect(() => assertWithinRateLimit('same-key', 2)).toThrow(IngestionRateLimitExceededError);
  });

  it('does not punish other keys', () => {
    assertWithinRateLimit('key-a', 1);
    expect(() => assertWithinRateLimit('key-b', 1)).not.toThrow();
  });
});

describe('assertQueueHasCapacity', () => {
  it('admits while below the cap and refuses at capacity with 429 semantics', () => {
    expect(() => assertQueueHasCapacity(0, 2)).not.toThrow();
    expect(() => assertQueueHasCapacity(1, 2)).not.toThrow();
    try {
      assertQueueHasCapacity(2, 2);
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(IngestionConcurrencyExceededError);
      expect((error as IngestionConcurrencyExceededError).status).toBe(429);
    }
  });
});

describe('clampBatchConcurrency', () => {
  it('defaults to the built-in default when the client does not ask', () => {
    expect(clampBatchConcurrency(undefined, 16)).toBe(2);
  });

  it('honors reasonable client requests', () => {
    expect(clampBatchConcurrency(3, 16)).toBe(3);
    expect(clampBatchConcurrency(1, 1)).toBe(1);
  });

  it('clamps to the per-batch ceiling regardless of the ask', () => {
    expect(clampBatchConcurrency(50, 16)).toBe(4);
  });

  it('never exceeds the global pipeline budget', () => {
    expect(clampBatchConcurrency(4, 2)).toBe(2);
    expect(clampBatchConcurrency(undefined, 1)).toBe(1);
  });

  it('floors fractional asks instead of rounding up', () => {
    expect(clampBatchConcurrency(2.9, 16)).toBe(2);
  });
});

describe('assertBatchWithinCapacity', () => {
  it('reserves the requested concurrency while slots remain', () => {
    // Budget 4: one active single (1) + one active batch at concurrency 2 = 3 used.
    expect(() => assertBatchWithinCapacity(3, 1, 4)).not.toThrow();
    expect(() => assertBatchWithinCapacity(0, 4, 4)).not.toThrow();
  });

  it('rejects with 429 semantics when the reservation would exceed the budget', () => {
    try {
      assertBatchWithinCapacity(3, 2, 4);
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(IngestionBatchConcurrencyExceededError);
      expect((error as IngestionBatchConcurrencyExceededError).status).toBe(429);
    }
  });

  it('refuses any reservation once the budget is fully used', () => {
    expect(() => assertBatchWithinCapacity(2, 1, 2)).toThrow(
      IngestionBatchConcurrencyExceededError,
    );
  });
});
