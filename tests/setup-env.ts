import fs from 'node:fs';
import path from 'node:path';

/**
 * Minimal .env loader for tests and scripts (no dependency on dotenv).
 * Values already present in process.env always win.
 */
export function loadEnvFile(filePath = path.resolve('.env')): void {
  if (!fs.existsSync(filePath)) return;
  const contents = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

loadEnvFile();

process.env.TEST_DATABASE_URL ??= 'postgresql://tax:tax@localhost:54329/colombian_tax';
// Tests must be fully isolated from deployed databases: always point both app
// and Mastra URLs at the local test instance.
process.env.APP_DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.MASTRA_DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.INGESTION_API_KEY ??= 'dev-local-ingestion-key';
// Tests are local-only; the public dev key is acceptable here by explicit opt-in.
process.env.ALLOW_DEV_INGESTION_KEY = 'true';
