/**
 * Deterministic fallback generation of image-scan fixtures (04-06) without any
 * external API: rasterize native-style table pages with MuPDF WASM, apply
 * pixel-level degradation (rotation, blur, noise, shadows, low contrast,
 * cropping) with pngjs, and wrap the results into single-page PDFs.
 *
 * Used when OPENAI_API_KEY is absent/invalid so the fixture matrix stays
 * complete and reproducible; photorealistic Gemini variants can replace them
 * later via `pnpm fixtures:generate`.
 */
import { PNG } from 'pngjs';

export type PngImage = InstanceType<typeof PNG>;
import type { PDFDocument } from 'pdf-lib';

function rotatePng(src: PngImage, degrees: number, background = 255): PngImage {
  const radians = (degrees * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const w = src.width;
  const h = src.height;
  const out = new PNG({ width: w, height: h }) as PngImage;
  const cx = w / 2;
  const cy = h / 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Inverse mapping keeps content coverage without holes.
      const dx = x - cx;
      const dy = y - cy;
      const sx = Math.round(cx + dx * cos + dy * sin);
      const sy = Math.round(cy - dx * sin + dy * cos);
      const dstIdx = (w * y + x) << 2;
      if (sx < 0 || sx >= w || sy < 0 || sy >= h) {
        out.data[dstIdx] = background;
        out.data[dstIdx + 1] = background;
        out.data[dstIdx + 2] = background;
        out.data[dstIdx + 3] = 255;
        continue;
      }
      const srcIdx = (w * sy + sx) << 2;
      out.data[dstIdx] = src.data[srcIdx]!;
      out.data[dstIdx + 1] = src.data[srcIdx + 1]!;
      out.data[dstIdx + 2] = src.data[srcIdx + 2]!;
      out.data[dstIdx + 3] = 255;
    }
  }
  return out;
}

/** Box blur with the given radius (one pass). */
function blurPng(src: PngImage, radius: number): PngImage {
  const { width: w, height: h } = src;
  const out = new PNG({ width: w, height: h }) as PngImage;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
          const idx = (w * ny + nx) << 2;
          r += src.data[idx]!;
          g += src.data[idx + 1]!;
          b += src.data[idx + 2]!;
          n++;
        }
      }
      const idx = (w * y + x) << 2;
      out.data[idx] = Math.round(r / n);
      out.data[idx + 1] = Math.round(g / n);
      out.data[idx + 2] = Math.round(b / n);
      out.data[idx + 3] = 255;
    }
  }
  return out;
}

function contrastPng(src: PngImage, factor: number): PngImage {
  const out = new PNG({ width: src.width, height: src.height }) as PngImage;
  for (let i = 0; i < src.data.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const v = src.data[i + c]! - 128;
      out.data[i + c] = Math.max(0, Math.min(255, Math.round(128 + v * factor)));
    }
    out.data[i + 3] = 255;
  }
  return out;
}

/** Deterministic noise (LCG) plus a soft diagonal shadow gradient. */
function degradePng(src: PngImage, noiseAmplitude: number): PngImage {
  const out = new PNG({ width: src.width, height: src.height }) as PngImage;
  let seed = 42;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const { width: w, height: h } = src;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (w * y + x) << 2;
      const shadow = Math.max(0, (x / w - 0.55)) * 90 + Math.max(0, (y / h - 0.6)) * 60;
      for (let c = 0; c < 3; c++) {
        const noise = (random() - 0.5) * 2 * noiseAmplitude;
        const v = src.data[idx + c]! - shadow + noise;
        out.data[idx + c] = Math.max(0, Math.min(255, Math.round(v)));
      }
      out.data[idx + 3] = 255;
    }
  }
  return out;
}

/** Crop margins as fractions of each edge (left, top, right, bottom). */
function cropPng(
  src: PngImage,
  left: number,
  top: number,
  right: number,
  bottom: number,
): PngImage {
  const x0 = Math.floor(src.width * left);
  const y0 = Math.floor(src.height * top);
  const x1 = Math.floor(src.width * (1 - right));
  const y1 = Math.floor(src.height * (1 - bottom));
  const w = x1 - x0;
  const h = y1 - y0;
  const out = new PNG({ width: w, height: h }) as PngImage;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const srcIdx = ((y0 + y) * src.width + (x0 + x)) << 2;
      const dstIdx = (w * y + x) << 2;
      out.data[dstIdx] = src.data[srcIdx]!;
      out.data[dstIdx + 1] = src.data[srcIdx + 1]!;
      out.data[dstIdx + 2] = src.data[srcIdx + 2]!;
      out.data[dstIdx + 3] = 255;
    }
  }
  return out;
}

export interface DegradationRecipe {
  rotate?: number;
  blur?: number;
  contrast?: number;
  noise?: number;
  crop?: [number, number, number, number];
}

export function applyDegradation(png: PngImage, recipe: DegradationRecipe): PngImage {
  let out: PngImage = png;
  if (recipe.crop) out = cropPng(out, ...recipe.crop);
  if (recipe.rotate) out = rotatePng(out, recipe.rotate);
  if (recipe.blur) out = blurPng(out, recipe.blur);
  if (recipe.contrast !== undefined) out = contrastPng(out, recipe.contrast);
  if (recipe.noise) out = degradePng(out, recipe.noise);
  return out;
}

export async function embedPngInPdf(doc: PDFDocument, png: PngImage): Promise<void> {
  const image = await doc.embedPng(PNG.sync.write(png));
  const page = doc.addPage([595.28, 841.89]);
  page.drawImage(image, { x: 0, y: 0, width: page.getWidth(), height: page.getHeight() });
}
