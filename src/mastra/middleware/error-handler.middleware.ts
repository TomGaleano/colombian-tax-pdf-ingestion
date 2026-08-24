import { ZodError } from 'zod';
import { getEnv } from '../../config/env.js';

export class ApiValidationError extends Error {
  constructor(
    message: string,
    readonly status: number = 400,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiValidationError';
  }
}

interface ErrorBoundaryContext {
  json(body: unknown, status: number): Response;
  req: { path: string };
  get(key: string): unknown;
}

/**
 * Global error boundary for custom API routes. Normalizes validation errors to
 * 400 and everything else to 500 without leaking internals.
 */
export const errorHandlerMiddleware = async (
  c: ErrorBoundaryContext,
  next: () => Promise<void>,
): Promise<Response | void> => {
  try {
    await next();
  } catch (error) {
    if (error instanceof ApiValidationError) {
      return c.json({ error: error.message, details: error.details ?? undefined }, error.status);
    }
    if (error instanceof ZodError) {
      return c.json({ error: 'Invalid request', details: error.issues }, 400);
    }
    const requestId = c.get('requestId') as string | undefined;
    console.error('[api] unhandled route error', {
      requestId,
      path: c.req.path,
      message: error instanceof Error ? error.message : String(error),
    });
    return c.json({ error: 'Internal server error' }, 500);
  }
};

/**
 * Handler-level error boundary. Mastra's dispatcher converts uncaught route
 * errors into generic 500s before global middleware can format them, so every
 * custom route wraps its handler with this.
 */
export function withErrorBoundary<C>(
  handler: (c: C) => Promise<Response>,
): (c: C) => Promise<Response> {
  return async (c: C) => {
    try {
      return await handler(c);
    } catch (error) {
      const jsonContext = c as unknown as ErrorBoundaryContext;
      if (error instanceof ApiValidationError) {
        return jsonContext.json(
          { error: error.message, details: error.details ?? undefined },
          error.status,
        );
      }
      if (error instanceof ZodError) {
        return jsonContext.json({ error: 'Invalid request', details: error.issues }, 400);
      }
      console.error('[api] unhandled route error', {
        path: jsonContext.req?.path,
        message: error instanceof Error ? error.message : String(error),
      });
      return jsonContext.json({ error: 'Internal server error' }, 500);
    }
  };
}

/** Shared helper for API-key protected routes. */
export function assertValidApiKey(headerValue: string | undefined): void {
  const env = getEnv();
  const provided = headerValue?.trim();
  if (!provided || provided !== env.INGESTION_API_KEY) {
    throw new ApiValidationError('Missing or invalid X-API-Key header', 401);
  }
}

/** Returns the route with its handler guarded by the error boundary. */
export function wrapApiRoute<T>(route: T): T {
  const { handler } = route as { handler?: unknown };
  if (typeof handler !== 'function') return route;
  const guarded = withErrorBoundary(handler as (c: never) => Promise<Response>);
  return { ...route, handler: guarded };
}
