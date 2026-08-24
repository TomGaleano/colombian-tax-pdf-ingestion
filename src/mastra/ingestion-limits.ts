import {
  DEFAULT_BATCH_CONCURRENCY,
  INGESTION_RATE_LIMIT_PER_MINUTE,
  MAX_BATCH_CONCURRENCY,
} from '../domain/constants/taxonomy.js';
import { ApiValidationError } from './middleware/error-handler.middleware.js';

/**
 * In-process ingestion admission control (ADR 0008).
 *
 * - Request floods are bounded by a per-key sliding window (pure, testable).
 * - Pipeline depth is bounded against the durable queue itself: POST refuses
 *   with 429 while the number of queued/running ingestion runs has reached the
 *   configured cap. Counting the durable rows (instead of a local semaphore)
 *   keeps the cap truthful across restarts because the workflow starts
 *   fire-and-forget (startAsync).
 */
export class IngestionRateLimitExceededError extends ApiValidationError {
  constructor() {
    super('Too many ingestion requests; retry after the rate window', 429);
    this.name = 'IngestionRateLimitExceededError';
  }
}

export class IngestionConcurrencyExceededError extends ApiValidationError {
  constructor() {
    super(
      'Too many ingestion pipelines already queued/running; retry once a slot frees',
      429,
    );
    this.name = 'IngestionConcurrencyExceededError';
  }
}

/** Sliding-window rate limiter state for any number of API keys. */
export interface RateWindow {
  windowStart: number;
  count: number;
}

export interface RateLimitState {
  maxPerWindow: number;
  windowMs: number;
  windows: Map<string, RateWindow>;
}

export function createRateLimitState(maxPerWindow: number, windowSeconds: number): RateLimitState {
  return { maxPerWindow, windowMs: windowSeconds * 1000, windows: new Map() };
}

/**
 * Returns true when the request is allowed and records it. Pure: takes `now` so
 * tests can advance time deterministically.
 */
export function allowRateLimitedRequest(
  state: RateLimitState,
  key: string,
  now: number,
): boolean {
  const window = state.windows.get(key);
  if (!window || now - window.windowStart >= state.windowMs) {
    state.windows.set(key, { windowStart: now, count: 1 });
    if (state.windows.size > 10_000) {
      for (const [k, w] of state.windows) {
        if (now - w.windowStart >= state.windowMs) state.windows.delete(k);
      }
    }
    return true;
  }
  if (window.count >= state.maxPerWindow) return false;
  window.count += 1;
  return true;
}

/** Singleton rate-limit state shared by every POST /v1/ingestions handler. */
let rateState: RateLimitState | null = null;

export function ingestionRateState(): RateLimitState {
  if (!rateState) {
    const configured = Number(process.env.INGESTION_RATE_LIMIT ?? INGESTION_RATE_LIMIT_PER_MINUTE);
    rateState = createRateLimitState(configured, 60);
  }
  return rateState;
}

/** Throws 429 when the key exceeded its request budget for the current minute. */
export function assertWithinRateLimit(apiKey: string, now: number = Date.now()): void {
  if (!allowRateLimitedRequest(ingestionRateState(), apiKey, now)) {
    throw new IngestionRateLimitExceededError();
  }
}

/**
 * Throws 429 when the durable queue is at capacity: `activeRuns` queued or
 * running pipelines must stay below `limit`.
 */
export function assertQueueHasCapacity(activeRuns: number, limit: number): void {
  if (activeRuns >= limit) {
    throw new IngestionConcurrencyExceededError();
  }
}

export class IngestionBatchConcurrencyExceededError extends ApiValidationError {
  constructor() {
    super(
      'Batch would exceed the ingestion pipeline budget; retry with a smaller batch or once slots free',
      429,
    );
    this.name = 'IngestionBatchConcurrencyExceededError';
  }
}

/**
 * Resolves the foreach concurrency for a batch: the client's ask (or the
 * default) clamped to the per-batch ceiling and to whatever is left of the
 * global pipeline budget. Pure so tests can pin every clamp.
 */
export function clampBatchConcurrency(
  requested: number | undefined,
  globalLimit: number,
): number {
  const base = requested ?? DEFAULT_BATCH_CONCURRENCY;
  return Math.max(1, Math.min(Math.floor(base), MAX_BATCH_CONCURRENCY, globalLimit));
}

/**
 * Throws 429 when reserving `requestedConcurrency` pipelines for a new batch
 * would push total reserved slots (standalone runs + declared batch
 * concurrency) past the global budget. Batches reserve their declared
 * concurrency up front, which keeps the cap truthful while children run
 * fire-and-forget inside foreach.
 */
export function assertBatchWithinCapacity(
  reservedSlots: number,
  requestedConcurrency: number,
  limit: number,
): void {
  if (reservedSlots + requestedConcurrency > limit) {
    throw new IngestionBatchConcurrencyExceededError();
  }
}

export function resetIngestionRateState(): void {
  rateState = null;
}
