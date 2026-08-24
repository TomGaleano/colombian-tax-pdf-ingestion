import { defineConfig } from 'drizzle-kit';

const url = process.env.APP_DATABASE_URL ?? process.env.TEST_DATABASE_URL;

if (!url) {
  throw new Error(
    'Set APP_DATABASE_URL (or TEST_DATABASE_URL) before running drizzle-kit commands.',
  );
}

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/infrastructure/database/schema/index.ts',
  out: './src/infrastructure/database/migrations',
  dbCredentials: { url },
  casing: 'snake_case',
  strict: true,
  verbose: true,
});
