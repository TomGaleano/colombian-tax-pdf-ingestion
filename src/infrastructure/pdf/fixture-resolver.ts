import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getEnv } from '../../config/env.js';

export class FixtureResolutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FixtureResolutionError';
  }
}

/**
 * Locates the bundled fixtures directory. Works from source, from `mastra dev`
 * bundles, and from deployed builds: walks upward from this module's location
 * until a directory containing fixtures/pdf/01-native-clean.pdf is found.
 */
function discoverFixturesDir(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    // Deployed layout: bundled under <output>/public/fixtures/pdf.
    const bundled = path.join(dir, 'public', 'fixtures', 'pdf');
    if (existsSync(path.join(bundled, '01-native-clean.pdf'))) return bundled;
    // Repo layout: <root>/fixtures/pdf.
    const candidate = path.join(dir, 'fixtures', 'pdf');
    if (existsSync(path.join(candidate, '01-native-clean.pdf'))) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  // Fall back to the process working directory.
  return path.join(process.cwd(), 'fixtures', 'pdf');
}

/**
 * Resolves `fixture://<name>.pdf` references against the bundled fixtures
 * directory. Only plain filenames are accepted - no traversal, no URLs.
 */
export function resolveFixturePath(documentReference: string): string {
  const match = /^fixture:\/\/([A-Za-z0-9][A-Za-z0-9._-]*\.pdf)$/.exec(documentReference);
  if (!match) {
    throw new FixtureResolutionError(
      `Unsupported documentReference "${documentReference}". Expected fixture://<name>.pdf`,
    );
  }
  const filename = match[1]!;
  const env = process.env.FIXTURES_DIR;
  const fixturesDir =
    env && env.length > 0 ? env : discoverFixturesDir();
  const resolved = path.resolve(fixturesDir, filename);
  if (!resolved.startsWith(path.resolve(fixturesDir) + path.sep)) {
    throw new FixtureResolutionError('Fixture path escapes the fixtures directory');
  }
  if (!existsSync(resolved)) {
    throw new FixtureResolutionError(`Fixture not found: ${filename}`);
  }
  return resolved;
}

export async function readFixtureBytes(documentReference: string): Promise<Buffer> {
  const fixturePath = resolveFixturePath(documentReference);
  return readFile(fixturePath);
}

export function currentStorageReference(documentReference: string, sha256: string): string {
  return `${documentReference}#${sha256.slice(0, 12)}`;
}

/** Used by tests and scripts to point the resolver at temporary directories. */
export function fixturesDirectory(): string {
  return getEnv().fixturesDir;
}
