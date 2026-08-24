/**
 * Deterministic native fixture generation (01-03) plus OpenAI gpt-image-2
 * based scan fixtures (04-06). Native PDFs contain a true text layer with
 * positioned table structures; scan fixtures wrap generated images into PDFs.
 *
 * Usage:
 *   pnpm fixtures:generate:native   # only 01-03, no API key needed
 *   pnpm fixtures:generate          # 01-06 (requires OPENAI_API_KEY)
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { PDFDocument, StandardFonts, rgb, type PDFFont } from 'pdf-lib';
import {
  expectedRecordsForContract,
  fixtureContract,
  fixtureContractHash,
  FIXTURE_CONTRACTS,
  formatColombian,
} from './fixture-data.js';

const FIXTURES_DIR = path.resolve('fixtures/pdf');

/** Deterministic per-row x jitter (no Math.random -> reproducible fixtures). */
function jitterForRow(rowIndex: number, base: number): number {
  return base + (((rowIndex * 37 + base * 13) % 17) - 8);
}

const A4 = { width: 595.28, height: 841.89 };

interface CellText {
  x: number;
  y: number;
  text: string;
  size?: number;
}

type Page = Awaited<ReturnType<PDFDocument['addPage']>>;


async function buildPdf(draw: (page: Page, font: PDFFont, bold: PDFFont) => void): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage([A4.width, A4.height]);
  draw(page, font, bold);
  return Buffer.from(await doc.save());
}

function drawTexts(page: Page, font: PDFFont, texts: CellText[]) {
  for (const t of texts) {
    page.drawText(t.text, {
      x: t.x,
      y: t.y,
      size: t.size ?? 9,
      font,
      color: rgb(0.1, 0.1, 0.12),
    });
  }
}



/* ------------------------------ fixture 01 ------------------------------ */

/** Clean retención salarios table: perfectly aligned columns. */
async function generate01(): Promise<void> {
  const contract = fixtureContract('01-native-clean.pdf');
  const rows = contract.rows.filter(row => row.kind === 'bracket');
  const bytes = await buildPdf((page, font, bold) => {
    const colX = [60, 220, 320, 420];
    let y = A4.height - 70;
    const lines: CellText[] = [
      { x: 60, y, text: contract.metadata.name.toUpperCase(), size: 12 },
    ];
    y -= 20;
    lines.push({ x: 60, y, text: contract.metadata.legalBasis, size: 10 });
    y -= 15;
    lines.push({
      x: 60,
      y,
      text: `Valor UVT año ${contract.metadata.taxYear}: COP ${formatColombian(Number(contract.metadata.uvtValueCop))}`,
      size: 10,
    });
    y -= 25;

    const headerY = y;
    const headers = ['Rango UVT', 'Desde (UVT)', 'Hasta (UVT)', 'Tarifa marginal'];
    headers.forEach((h, i) => lines.push({ x: colX[i]!, y: headerY, text: h }));

    let rowY = headerY - 18;
    for (const row of rows) {
      lines.push({ x: colX[0]!, y: rowY, text: row.printed.label });
      lines.push({ x: colX[1]!, y: rowY, text: row.printed.lower });
      lines.push({
        x: colX[2]!,
        y: rowY,
        text: row.printed.upper,
      });
      lines.push({ x: colX[3]!, y: rowY, text: row.rateText });
      rowY -= 16;
    }

    // Legal basis + decree footer
    lines.push({
      x: 60,
      y: rowY - 10,
      text: `Base legal: ${contract.metadata.legalBasis}.`,
    });
    lines.push({
      x: 60,
      y: rowY - 24,
      text: `${contract.metadata.decreeResolucion} - Valor de la UVT para ${contract.metadata.taxYear}: COP ${formatColombian(Number(contract.metadata.uvtValueCop))}.`,
    });
    lines.push({ x: 60, y: 40, text: 'Documento sintético de prueba - no constituir asesoría oficial.', size: 7 });

    drawTexts(page, font, lines);
    void bold;
  });
  fs.writeFileSync(path.join(FIXTURES_DIR, '01-native-clean.pdf'), bytes);
}

/* ------------------------------ fixture 02 ------------------------------ */

/** Messy layout: jittered columns, multiline concept cells -> text_llm route. */
async function generate02(): Promise<void> {
  const contract = fixtureContract('02-native-messy.pdf');
  const rows = contract.rows.filter(row => row.kind === 'concept');
  const bytes = await buildPdf((page, font, bold) => {
    let y = A4.height - 70;
    const lines: CellText[] = [];
    lines.push({ x: 55, y, text: contract.metadata.name.toUpperCase(), size: 11 });
    y -= 16;
    lines.push({ x: 58, y, text: contract.metadata.legalBasis });
    y -= 14;
    lines.push({
      x: 57,
      y,
      text: `Valor UVT ${contract.metadata.taxYear} = $ ${formatColombian(Number(contract.metadata.uvtValueCop))}`,
    });
    y -= 22;

    // Header with irregular spacing and jittered alignment.
    lines.push({ x: 62, y, text: 'CONCEPTO', size: 9 });
    lines.push({ x: 236, y: y + 2, text: 'DECLARANTES', size: 9 });
    lines.push({ x: 402, y: y - 1, text: 'NO DECLARANTES', size: 9 });
    y -= 14;

    let lineIndex = 0;
    for (const concept of rows) {
      // Concept name split across two visual lines (merged/multiline cell).
      const words = concept.conceptName.split(' ');
      const firstLine = words.slice(0, Math.ceil(words.length / 2)).join(' ');
      const secondLine = words.slice(Math.ceil(words.length / 2)).join(' ');
      lines.push({ x: jitterForRow(lineIndex, 66), y, text: firstLine });
      if (secondLine) lines.push({ x: jitterForRow(lineIndex + 1, 63), y: y - 10, text: secondLine });

      // Base + tarifa printed as separate items with inconsistent gaps.
      lines.push({ x: jitterForRow(lineIndex + 2, 240), y, text: `Base: ${concept.entries[0]!.minBaseUvt} UVT` });
      lines.push({ x: jitterForRow(lineIndex + 3, 330), y: y + 3, text: concept.entries[0]!.rateText });
      lines.push({ x: jitterForRow(lineIndex + 4, 406), y: y - 2, text: `Base: ${concept.entries[1]!.minBaseUvt} UVT` });
      lines.push({ x: jitterForRow(lineIndex + 5, 500), y: y + 1, text: concept.entries[1]!.rateText });
      lineIndex += 7;

      y -= secondLine ? 26 : 18;
    }

    lines.push({ x: 52, y: y - 6, text: '(*) Tarifas aplicables a partir del 1 de enero de 2025.', size: 7 });
    lines.push({ x: 52, y: y - 15, text: 'Nota: bases expresadas en UVT según el valor de la vigencia correspondiente.', size: 7 });

    drawTexts(page, font, lines);
    void bold;
  });
  fs.writeFileSync(path.join(FIXTURES_DIR, '02-native-messy.pdf'), bytes);
}

/* ------------------------------ fixture 03 ------------------------------ */

/** Mixed units/formats: UVT ranges beside COP amounts, footnotes -> text_llm. */
async function generate03(): Promise<void> {
  const contract = fixtureContract('03-text-extractable-irregular.pdf');
  const rows = contract.rows.filter(row => row.kind === 'bracket');
  const bytes = await buildPdf((page, font, bold) => {
    let y = A4.height - 70;
    const lines: CellText[] = [];
    lines.push({ x: 50, y, text: contract.metadata.name.toUpperCase(), size: 11 });
    y -= 16;
    lines.push({ x: 50, y, text: contract.metadata.legalBasis });
    y -= 14;
    lines.push({
      x: 50,
      y,
      text: `UVT ${contract.metadata.taxYear}: ${formatColombian(Number(contract.metadata.uvtValueCop))}`,
      size: 8,
    });
    y -= 22;

    lines.push({ x: 56, y: y + 4, text: 'Concepto / Renta' });
    lines.push({ x: 250, y, text: 'Límite inferior' });
    lines.push({ x: 350, y, text: 'Límite superior' });
    lines.push({ x: 452, y, text: 'Tarifa' });
    y -= 14;

    rows.forEach((row, index) => {
      const j = ((index * 29) % 19) - 9;
      const lower = row.lowerUvt === null ? `${row.lowerCop} COP` : `${row.lowerUvt} UVT`;
      const upper = row.upperUvt === null
        ? row.upperCop === null ? 'en adelante' : `${row.upperCop} COP`
        : `${row.upperUvt} UVT`;
      lines.push({ x: 58 + j, y, text: row.description });
      lines.push({ x: 252 + ((index * 17) % 13) - 6, y: y - 1, text: lower });
      lines.push({ x: 352 + ((index * 23) % 15) - 7, y: y + 1, text: upper });
      lines.push({ x: 454 + ((index * 31) % 11) - 5, y, text: row.rateText });
      y -= 17;
    });

    lines.push({ x: 46, y: y - 8, text: 'Nota metodológica: los límites mezclan unidades UVT y pesos colombianos a propósito;', size: 7 });
    lines.push({ x: 46, y: y - 17, text: 'el formato colombiano usa punto como separador de miles y coma decimal.', size: 7 });
    lines.push({ x: 46, y: 40, text: 'Fixture sintético con valores ilustrativos basados en la estructura del E.T.', size: 7 });

    drawTexts(page, font, lines);
    void bold;
  });
  fs.writeFileSync(path.join(FIXTURES_DIR, '03-text-extractable-irregular.pdf'), bytes);
}

function fileSha256(filePath: string): string {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

/**
 * Writes the generated numeric contracts and links them from the manifest.
 * This is deliberately done after PDF generation so the manifest records both
 * the source-contract hash and the exact PDF hash used by the verifier.
 */
function writeContractArtifacts(): void {
  const expectedDir = path.resolve('fixtures/expected');
  const manifestPath = path.resolve('fixtures/manifests/fixture-manifest.json');
  fs.mkdirSync(expectedDir, { recursive: true });

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    fixtures: Array<Record<string, unknown> & { filename: string }>;
  };

  for (const entry of manifest.fixtures) {
    const contract = FIXTURE_CONTRACTS[entry.filename];
    if (!contract) continue;
    const contractHash = fixtureContractHash(contract);
    const artifact = {
      ...contract,
      contractHash,
      expectedRecords: expectedRecordsForContract(contract),
    };
    fs.writeFileSync(
      path.join(expectedDir, `${entry.filename}.contract.json`),
      `${JSON.stringify(artifact, null, 2)}\n`,
    );

    entry.contractPath = `fixtures/expected/${entry.filename}.contract.json`;
    entry.contractHash = contractHash;
    entry.contractRecordCount = contract.expectedRecordCount;
    const pdfPath = path.join(FIXTURES_DIR, entry.filename);
    if (fs.existsSync(pdfPath)) entry.pdfSha256 = fileSha256(pdfPath);
  }

  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

/* ------------------------------ scan fixtures ------------------------------ */

/**
 * Fallback scan generation: rasterize existing native fixtures with MuPDF and
 * degrade them deterministically. Used when OpenAI image generation is unavailable.
 */
async function generateFallbackScans(): Promise<void> {
  const mupdf = await import('mupdf');
  const { PNG } = await import('pngjs');
  const { PDFDocument } = await import('pdf-lib');
  const { applyDegradation, embedPngInPdf } = await import('./image-degradation.js');

  const recipes: Array<{
    output: string;
    from: string;
    recipe: Parameters<typeof applyDegradation>[1];
  }> = [
    { output: '04-image-scan-clean.pdf', from: '01-native-clean.pdf', recipe: { contrast: 1.15, noise: 4 } },
    {
      output: '05-image-scan-degraded.pdf',
      from: '02-native-messy.pdf',
      recipe: { rotate: 3, blur: 1, contrast: 0.55, noise: 14 },
    },
    {
      output: '06-unusable.pdf',
      from: '03-text-extractable-irregular.pdf',
      recipe: { crop: [0.18, 0.25, 0.2, 0.3], rotate: 15, blur: 3, contrast: 0.35, noise: 30 },
    },
  ];

  for (const { output, from, recipe } of recipes) {
    const bytes = fs.readFileSync(path.join(FIXTURES_DIR, from));
    const doc = mupdf.Document.openDocument(new Uint8Array(bytes), 'application/pdf');
    const page = doc.loadPage(0);
    try {
      const pixmap = page.toPixmap(mupdf.Matrix.scale(2, 2), mupdf.ColorSpace.DeviceRGB, false, true);
      try {
        let png = PNG.sync.read(Buffer.from(pixmap.asPNG())) as InstanceType<typeof PNG>;
        png = applyDegradation(png, recipe);
        const outDoc = await PDFDocument.create();
        await embedPngInPdf(outDoc, png);
        fs.writeFileSync(path.join(FIXTURES_DIR, output), Buffer.from(await outDoc.save()));
        console.log(`fallback scan written: ${output} (from ${from})`);
      } finally {
        pixmap.destroy();
      }
    } finally {
      page.destroy();
    }
  }
}

/* ------------------------------ main ------------------------------ */

async function main() {
  fs.mkdirSync(FIXTURES_DIR, { recursive: true });
  await Promise.all([generate01(), generate02(), generate03()]);
  console.log('native fixtures written to fixtures/pdf/');

  const nativeOnly = process.argv.includes('--native-only');
  if (nativeOnly) {
    writeContractArtifacts();
    return;
  }

  const forceFallback = process.argv.includes('--fallback-scans');
  const apiKey = process.env.OPENAI_API_KEY;
  let generatedWithOpenAi = false;

  if (!forceFallback && apiKey) {
    try {
      const { generateScanFixtures } = await import('./generate-scan-fixtures.js');
      await generateScanFixtures(FIXTURES_DIR, apiKey);
      generatedWithOpenAi = true;
    } catch (error) {
      console.warn(`[fixtures] OpenAI generation failed (${(error as Error).message.slice(0, 200)})`);
      console.warn('[fixtures] falling back to deterministic degraded scans.');
    }
  } else if (!apiKey) {
    console.warn('[fixtures] OPENAI_API_KEY not set - using deterministic degraded scans for 04-06.');
  }

  if (!generatedWithOpenAi) await generateFallbackScans();
  writeContractArtifacts();
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
