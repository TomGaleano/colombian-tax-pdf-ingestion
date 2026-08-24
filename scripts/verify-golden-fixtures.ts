/**
 * Verifies checked-in golden expectations by running the golden test suite.
 * Equivalent to `pnpm test:golden`; provided for evaluator convenience.
 *
 * RUN_LIVE_GOLDEN=true switches the suite into live-model comparison mode.
 */
import { spawnSync } from 'node:child_process';

const result = spawnSync('pnpm', ['exec', 'vitest', 'run', 'tests/golden'], {
  stdio: 'inherit',
  env: process.env,
});
process.exit(result.status ?? 1);
