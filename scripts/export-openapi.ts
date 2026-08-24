/**
 * Exports the OpenAPI document from a running Mastra server and checks it
 * against the committed contract for drift.
 *
 * Usage:
 *   pnpm dev                                  # in one shell
 *   BASE_URL=http://localhost:4111 pnpm openapi:export
 */
import fs from 'node:fs';
import path from 'node:path';

const baseUrl = (process.env.BASE_URL ?? 'http://localhost:4111').replace(/\/$/, '');
const outputPath = process.env.OPENAPI_OUTPUT ?? path.resolve('docs/api/openapi.json');
const checkOnly = process.argv.includes('--check');

async function main(): Promise<void> {
  const response = await fetch(`${baseUrl}/api/openapi.json`);
  if (!response.ok) {
    throw new Error(`Failed to fetch OpenAPI document: ${response.status} ${response.statusText}`);
  }
  const spec = await response.text();

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });

  if (checkOnly && fs.existsSync(outputPath)) {
    const committed = fs.readFileSync(outputPath, 'utf8');
    if (committed.trim() !== spec.trim()) {
      console.error('OpenAPI drift detected: served spec differs from docs/api/openapi.json.');
      console.error('Run `pnpm openapi:export` after intentional API changes and commit the result.');
      process.exit(1);
    }
    console.log('OpenAPI contract matches the served specification.');
    return;
  }

  fs.writeFileSync(outputPath, spec);
  console.log(`OpenAPI document written to ${path.relative(process.cwd(), outputPath)}`);
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
