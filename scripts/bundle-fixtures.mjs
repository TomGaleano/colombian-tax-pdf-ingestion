/**
 * Copies fixtures/pdf into src/mastra/public/fixtures/pdf so `mastra build`
 * includes them in the deploy bundle (the bundler copies src/mastra/public).
 * Run automatically as part of `pnpm build`.
 */
import fs from 'node:fs';
import path from 'node:path';

const source = path.resolve('fixtures/pdf');
const target = path.resolve('src/mastra/public/fixtures/pdf');

if (!fs.existsSync(source)) {
  console.error(`Missing ${source} - run pnpm fixtures:generate:native first.`);
  process.exit(1);
}

fs.rmSync(target, { recursive: true, force: true });
fs.mkdirSync(target, { recursive: true });
for (const file of fs.readdirSync(source)) {
  fs.copyFileSync(path.join(source, file), path.join(target, file));
}
console.log(`Bundled ${fs.readdirSync(target).length} fixture PDFs into src/mastra/public/fixtures/pdf`);
