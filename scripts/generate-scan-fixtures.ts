/**
 * Image-scan fixture generation via OpenAI's gpt-image-2 Image API
 * (POST https://api.openai.com/v1/images/generations) using plain fetch.
 *
 * Prompts are built from the seeded fixture contracts in fixture-data.ts. The
 * contract is the source of truth for every digit; the model is asked to
 * typeset that exact transcription, then the live E2E verifier checks whether
 * a vision extractor can recover the same normalized rows.
 *
 * Generates photorealistic synthetic "scans" of Colombian tax tables at three
 * quality tiers, then wraps the returned PNGs into single-page PDFs.
 *
 * Development-only: requires OPENAI_API_KEY.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import {
  contractPromptBlock,
  fixtureContract,
  fixtureContractHash,
} from './fixture-data.js';

export const IMAGE_MODEL = 'gpt-image-2';
export const IMAGE_SIZE = '1024x1536';
export const IMAGE_ENDPOINT = 'https://api.openai.com/v1/images/generations';

const cleanSalaryContract = fixtureContract('04-image-scan-clean.pdf');
const degradedConceptContract = fixtureContract('05-image-scan-degraded.pdf');

function exactTypesettingInstructions(contractBlock: string): string {
  return [
    'This is a document typesetting task, not a creative interpretation.',
    'Create one portrait page containing a large, readable printed tax table.',
    'The canonical transcription below is authoritative. Copy every digit, decimal separator, percent sign, unit, row, and label exactly.',
    'Render every row exactly once. Do not add, omit, reorder, round, translate, or substitute values.',
    'Apply photographic realism and physical scan defects only after the text has been typeset.',
    'Do not include UI selections, cursor icons, callouts, annotations, watermarks, decorative text, or unrelated numbers.',
    contractBlock,
  ].join('\n\n');
}

export const SCAN_PROMPTS: Record<string, { prompt: string; note: string }> = {
  '04-image-scan-clean.pdf': {
    prompt: [
      'Photorealistic scan of a printed Colombian tax document on clean white paper.',
      'The page is perfectly straight, evenly lit, sharply focused, high contrast, and photographed square-on.',
      'Use a four-column table: Rango UVT, Desde (UVT), Hasta (UVT), Tarifa marginal.',
      'Make the table occupy most of the page with generous cell padding so every number is legible.',
      exactTypesettingInstructions(contractPromptBlock(cleanSalaryContract)),
    ].join('\n\n'),
    note: 'crisp scan',
  },
  '05-image-scan-degraded.pdf': {
    prompt: [
      'Photorealistic phone photograph of a printed Colombian tax table page.',
      'The table remains fully readable but has a mild 3-degree perspective skew, soft corner shadow, slightly low contrast, and mild motion blur.',
      'Use a three-column table: CONCEPTO, DECLARANTES, NO DECLARANTES.',
      'Keep all five concept rows and both filer-type values; the construction-contract row must not be omitted.',
      'The left edge may be slightly cropped, but no canonical row or numeric cell may be cut off.',
      exactTypesettingInstructions(contractPromptBlock(degradedConceptContract)),
    ].join('\n\n'),
    note: 'degraded scan',
  },
  '06-unusable.pdf': {
    prompt: [
      'Extremely degraded photograph of a printed Colombian tax table document.',
      'Rotate it approximately 15 degrees, crop away most of the page, apply heavy blur, compression artifacts, a dark shadow over the text, and very low contrast.',
      'The remaining fragments must be unreadable. Do not create replacement legible numbers or words.',
      'This fixture intentionally tests the manual-review threshold.',
    ].join('\n\n'),
    note: 'unusable scan',
  },
};

interface OpenAiImageResponse {
  data?: Array<{ b64_json?: string; revised_prompt?: string }>;
  error?: { message?: string; type?: string; code?: string };
}

/**
 * Generates one image via the OpenAI Images API and returns the decoded image
 * buffer. Exported so the opt-in E2E test can verify a fresh generation without
 * mutating the checked-in fixtures.
 */
export async function generateImage(openAiApiKey: string, prompt: string): Promise<Buffer> {
  const response = await fetch(IMAGE_ENDPOINT, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${openAiApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: IMAGE_MODEL,
      prompt,
      size: IMAGE_SIZE,
      quality: 'high',
      output_format: 'png',
    }),
  });

  const body = (await response.json()) as OpenAiImageResponse;
  if (!response.ok) {
    throw new Error(
      `OpenAI Images API ${response.status}: ${(body.error?.message ?? 'unknown error').slice(0, 300)}`,
    );
  }

  const b64 = body.data?.[0]?.b64_json;
  if (!b64) throw new Error('OpenAI Images API response contained no b64_json image data');
  return Buffer.from(b64, 'base64');
}

export async function wrapImageIntoPdf(imageBuffer: Buffer, outputPath: string): Promise<void> {
  const doc = await PDFDocument.create();
  const isPng = imageBuffer[0] === 0x89 && imageBuffer[1] === 0x50;
  const image = isPng ? await doc.embedPng(imageBuffer) : await doc.embedJpg(imageBuffer);
  const page = doc.addPage([595.28, 841.89]);
  const scale = Math.min(page.getWidth() / image.width, page.getHeight() / image.height);
  const width = image.width * scale;
  const height = image.height * scale;
  page.drawImage(image, {
    x: (page.getWidth() - width) / 2,
    y: (page.getHeight() - height) / 2,
    width,
    height,
  });
  fs.writeFileSync(outputPath, Buffer.from(await doc.save()));
}

function fileSha256(filePath: string): string {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

/** Generates the three scan fixtures into the given directory. */
export async function generateScanFixtures(dir: string, apiKey: string): Promise<void> {
  console.log(`[fixtures] using model: ${IMAGE_MODEL}`);

  for (const [filename, spec] of Object.entries(SCAN_PROMPTS)) {
    process.stdout.write(`[fixtures] generating ${filename} (${spec.note})...`);
    const image = await generateImage(apiKey, spec.prompt);
    await wrapImageIntoPdf(image, path.join(dir, filename));
    console.log(' done');
  }

  const metaPath = path.join(path.dirname(dir), 'manifests', 'scan-generation.json');
  fs.mkdirSync(path.dirname(metaPath), { recursive: true });
  fs.writeFileSync(
    metaPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        sdk: 'openai v1/images/generations',
        model: IMAGE_MODEL,
        imageSize: IMAGE_SIZE,
        contractHashes: Object.fromEntries(
          Object.keys(SCAN_PROMPTS).map(filename => [filename, fixtureContractHash(fixtureContract(filename))]),
        ),
        pdfSha256: Object.fromEntries(
          Object.keys(SCAN_PROMPTS).map(filename => [filename, fileSha256(path.join(dir, filename))]),
        ),
        prompts: Object.fromEntries(Object.entries(SCAN_PROMPTS).map(([k, v]) => [k, v.prompt])),
      },
      null,
      2,
    ),
  );

}
