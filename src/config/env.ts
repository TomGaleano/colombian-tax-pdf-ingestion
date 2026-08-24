import { z } from 'zod';
import { INGESTION_CONCURRENCY_LIMIT, INGESTION_RATE_LIMIT_PER_MINUTE, LLM_TIMEOUT_MS, VISION_PAGE_CONCURRENCY } from '../domain/constants/taxonomy';

/** Public dev fallback key. Never acceptable in production: it ships in Git. */
const DEV_INGESTION_KEY = 'dev-local-ingestion-key';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_DATABASE_URL: z.url(),
  MASTRA_DATABASE_URL: z.url(),
  // Local/dev fallback; deployments must set a strong key via platform variables.
  INGESTION_API_KEY: z.string().min(16).default(DEV_INGESTION_KEY),
  // Mastra bundles bake NODE_ENV=production into every runtime (dev included),
  // so the public dev key must be explicitly opted into where it is safe:
  // local development only. Never set this on a deployed environment.
  ALLOW_DEV_INGESTION_KEY: z.stringbool().default(false),
  OPENCODE_API_KEY: z.string().min(1).optional(),
  FIXTURES_DIR: z.string().min(1).optional(),
  TEST_DATABASE_URL: z.url().optional(),
  RUN_LIVE_GOLDEN: z.stringbool().default(false),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  INGESTION_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(INGESTION_CONCURRENCY_LIMIT),
  INGESTION_RATE_LIMIT: z.coerce.number().int().min(1).default(INGESTION_RATE_LIMIT_PER_MINUTE),
  LLM_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(600_000).default(LLM_TIMEOUT_MS),
  VISION_PAGE_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(VISION_PAGE_CONCURRENCY),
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
  if (value.INGESTION_API_KEY === DEV_INGESTION_KEY && !value.ALLOW_DEV_INGESTION_KEY) {
    throw new Error(
      'Invalid environment configuration:\n' +
        '  - INGESTION_API_KEY: the publicly-known dev key is not acceptable outside local development. ' +
        'Set a strong INGESTION_API_KEY, or set ALLOW_DEV_INGESTION_KEY=true explicitly for local runs.',
    );
  }
  if (value.INGESTION_API_KEY === DEV_INGESTION_KEY) {
    console.warn(
      '[env] INGESTION_API_KEY is the public dev key (ALLOW_DEV_INGESTION_KEY=true); never deploy this configuration',
    );
  }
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
