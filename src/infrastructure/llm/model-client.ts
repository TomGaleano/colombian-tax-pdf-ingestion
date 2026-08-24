import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';

export const OPENCODE_BASE_URL = 'https://opencode.ai/zen/go/v1';

/** Cheap structured-output workhorse for text normalization. */
export const TEXT_MODEL_ID = 'mimo-v2.5';
/** Vision-capable model for scanned tables.
 * Note: gpt-5.6-luna accepts images on its native endpoint but the
 * OpenAI-compatible gateway currently returns HTTP 500 for any image part,
 * so vision extraction uses DeepSeek V4 Flash Vision (explicitly multimodal
 * over chat/completions). See ADR 0003. */
export const VISION_MODEL_ID = 'deepseek-v4-flash-vision-exp';

export function createTextModel(apiKey: string): LanguageModel {
  return createOpenAICompatible({
    name: 'opencode-go',
    baseURL: OPENCODE_BASE_URL,
    apiKey,
    // Table extraction needs room; fixtures are small but real documents are not.
  })(TEXT_MODEL_ID);
}

export function createVisionModel(apiKey: string): LanguageModel {
  return createOpenAICompatible({
    name: 'opencode-go',
    baseURL: OPENCODE_BASE_URL,
    apiKey,
  })(VISION_MODEL_ID);
}
