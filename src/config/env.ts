import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_DATABASE_URL: z.url(),
  MASTRA_DATABASE_URL: z.url(),
  // Local/dev fallback; deployments must set a strong key via platform variables.
  INGESTION_API_KEY: z
    .string()
    .min(16)
    .default('dev-local-ingestion-key'),
  OPENCODE_API_KEY: z.string().min(1).optional(),
  FIXTURES_DIR: z.string().min(1).optional(),
  TEST_DATABASE_URL: z.url().optional(),
  RUN_LIVE_GOLDEN: z.stringbool().default(false),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
});

export type AppEnv = z.infer<typeof envSchema> & {
  llmConfigured: boolean;
  fixturesDir: string;
};

let cached: AppEnv | null = null;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map(i => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  const value = parsed.data;
  return {
    ...value,
    llmConfigured: Boolean(value.OPENCODE_API_KEY),
    // Bundled fixture location; overridable for local runs.
    fixturesDir: value.FIXTURES_DIR ?? 'fixtures/pdf',
  };
}

export function getEnv(): AppEnv {
  if (!cached) {
    cached = loadEnv();
  }
  return cached;
}

export function resetEnvCache(): void {
  cached = null;
}
