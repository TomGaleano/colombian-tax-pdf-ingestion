import { generateText } from 'ai';
import { z } from 'zod';
import type { LanguageModel } from 'ai';

export class StructuredOutputError extends Error {
  constructor(
    message: string,
    readonly rawText?: string,
  ) {
    super(message);
    this.name = 'StructuredOutputError';
  }
}

/**
 * Extracts the first balanced JSON object from model output, tolerating code
 * fences and surrounding prose.
 */
function extractJsonBlock(text: string): string {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const candidate = (fenced?.[1] ?? text).trim();
  const start = candidate.indexOf('{');
  if (start === -1) {
    throw new StructuredOutputError('model output contained no JSON object', text.slice(0, 400));
  }
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return candidate.slice(start, i + 1);
    }
  }
  throw new StructuredOutputError('unbalanced JSON object in model output', candidate.slice(0, 400));
}

/**
 * Provider-portable structured output: sends the JSON schema explicitly in the
 * prompt (gateways behind OpenAI-compatible APIs do not reliably support
 * schema-in-responseFormat), then parses and validates locally with Zod.
 * One repair round-trip is attempted when validation fails.
 */
export async function generateStructured<T extends z.ZodType>(options: {
  model: LanguageModel;
  schema: T;
  system: string;
  userContent: string | Array<{ type: 'text'; text: string } | { type: 'image'; image: Buffer }>;
  maxTokens?: number;
  /** Per-attempt timeout; a hung provider aborts instead of blocking the run forever. */
  timeoutMs?: number;
}): Promise<z.infer<T>> {
  const { model, schema, system, userContent } = options;
  const timeoutMs = options.timeoutMs ?? 90_000;
  const jsonSchema = z.toJSONSchema(schema, { io: 'output' });
  const schemaBlock = [
    'You MUST respond with a single JSON object conforming EXACTLY to this JSON Schema.',
    'Do not add commentary, markdown fences, or fields not present in the schema.',
    'JSON SCHEMA:',
    JSON.stringify(jsonSchema),
  ].join('\n');

  const parts =
    typeof userContent === 'string'
      ? [{ type: 'text' as const, text: `${schemaBlock}\n\n${userContent}` }]
      : [{ type: 'text' as const, text: schemaBlock }, ...userContent];

  let lastError: unknown = null;

  for (let attempt = 0; attempt < 3; attempt++) {
    const attemptParts =
      attempt === 0
        ? parts
        : [
            ...parts,
            {
              type: 'text' as const,
              text: `\nYour previous response was invalid: ${(lastError as Error).message.slice(0, 300)}\nRespond again with ONLY the corrected JSON object.`,
            },
          ];

    const response = await generateText({
      model,
      system,
      messages: [{ role: 'user', content: attemptParts }],
      maxOutputTokens: options.maxTokens,
      // Bounded patience: aborts a hung provider call per attempt.
      abortSignal: AbortSignal.timeout(timeoutMs),
    });

    try {
      const json = extractJsonBlock(response.text);
      const parsed = schema.parse(JSON.parse(json));
      return parsed as z.infer<T>;
    } catch (error) {
      lastError = error instanceof SyntaxError ? new Error('invalid JSON syntax') : error;
    }
  }

  throw new StructuredOutputError(
    `structured output failed after retries: ${(lastError as Error).message}`,
  );
}
