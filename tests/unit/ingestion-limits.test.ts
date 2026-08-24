import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  IngestionConcurrencyExceededError,
  IngestionRateLimitExceededError,
  allowRateLimitedRequest,
  assertQueueHasCapacity,
  assertWithinRateLimit,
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
