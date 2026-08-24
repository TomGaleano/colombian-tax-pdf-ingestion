/**
 * Assigns a stable request id to every request and echoes it back, so
 * evaluator bug reports can be correlated with server logs.
 *
 * Structurally compatible with Mastra's `MiddlewareHandler`.
 */
export const requestIdMiddleware = async (
  c: { header(name: string, value: string): void; set(key: string, value: unknown): void },
  next: () => Promise<void>,
): Promise<void> => {
  const requestId = crypto.randomUUID();
  c.set('requestId', requestId);
  c.header('X-Request-Id', requestId);
  await next();
};
