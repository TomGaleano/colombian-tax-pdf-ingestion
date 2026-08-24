import { getEnv } from '../../config/env.js';
import type { ExtractionResult } from '../../domain/schemas/tax-record.schema.js';
import { extractionResultSchema } from '../../domain/schemas/tax-record.schema.js';
import { createTextModel, createVisionModel, TEXT_MODEL_ID, VISION_MODEL_ID } from './model-client.js';
import {
  SYSTEM_PROMPT,
  textExtractionUserPrompt,
  visionExtractionUserPrompt,
  currentPromptVersion,
} from './prompts.js';
import { generateStructured } from './structured-generator.js';
import type { RenderedPage } from '../pdf/pdf-renderer.js';

export interface ExtractionModelInfo {
  modelName: string;
  promptVersion: string;
}

export interface TextExtractionInput {
  sourceText: string;
}

export interface VisionExtractionInput {
  pages: RenderedPage[];
}

export interface ExtractionCallResult {
  result: ExtractionResult;
  model: ExtractionModelInfo;
}

export interface ExtractionAdapter {
  extractFromText(input: TextExtractionInput): Promise<ExtractionCallResult>;
  extractFromImages(input: VisionExtractionInput): Promise<ExtractionCallResult>;
}

export class AdapterNotConfiguredError extends Error {
  constructor() {
    super('OPENCODE_API_KEY is not configured; LLM extraction routes are unavailable');
    this.name = 'AdapterNotConfiguredError';
  }
}

class OpencodeGoExtractionAdapter implements ExtractionAdapter {
  async extractFromText(input: TextExtractionInput): Promise<ExtractionCallResult> {
    const env = getEnv();
    const apiKey = requireApiKey();
    const result = await generateStructured({
      model: createTextModel(apiKey),
      schema: extractionResultSchema,
      system: SYSTEM_PROMPT,
      userContent: textExtractionUserPrompt(input.sourceText),
      maxTokens: 8000,
      timeoutMs: env.LLM_TIMEOUT_MS,
    });
    return {
      result,
      model: { modelName: TEXT_MODEL_ID, promptVersion: currentPromptVersion },
    };
  }

  async extractFromImages(input: VisionExtractionInput): Promise<ExtractionCallResult> {
    const env = getEnv();
    const apiKey = requireApiKey();
    const content: Array<
      { type: 'text'; text: string } | { type: 'image'; image: Buffer }
    > = [
      { type: 'text', text: visionExtractionUserPrompt(input.pages.length) },
      ...input.pages.map(page => ({
        type: 'image' as const,
        image: Buffer.from(page.base64, 'base64'),
      })),
    ];
    const result = await generateStructured({
      model: createVisionModel(apiKey),
      schema: extractionResultSchema,
      system: SYSTEM_PROMPT,
      userContent: content,
      maxTokens: 8000,
      timeoutMs: env.LLM_TIMEOUT_MS,
    });
    return {
      result,
      model: { modelName: VISION_MODEL_ID, promptVersion: currentPromptVersion },
    };
  }
}

function requireApiKey(): string {
  const env = getEnv();
  if (!env.OPENCODE_API_KEY) throw new AdapterNotConfiguredError();
  return env.OPENCODE_API_KEY;
}

let override: ExtractionAdapter | null = null;

/** Production adapter backed by opencode-go over OpenCode Zen. */
export function getExtractionAdapter(): ExtractionAdapter {
  if (override) return override;
  return new OpencodeGoExtractionAdapter();
}

/** Test seam: inject a deterministic/mock adapter. */
export function setExtractionAdapter(adapter: ExtractionAdapter | null): void {
  override = adapter;
}
