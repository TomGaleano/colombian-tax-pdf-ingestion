import { PROMPT_VERSION } from '../../domain/constants/taxonomy.js';

export const SYSTEM_PROMPT = `You are a precise data-extraction engine for Colombian tax tables (DIAN / Estatuto Tributario).
You output ONLY JSON conforming to the provided schema. Never invent values.

Rules:
- Every extracted record MUST include sourcePage (1-based page number in this document) and sourceEvidence: a short VERBATIM snippet of the source text the row came from.
- Preserve numbers exactly as printed; do not convert currencies or percentages. Colombian format like "1.700,00" stays as-is.
- Percentages keep their "%" suffix if present ("19%").
- Upper bounds expressed as "en adelante", "En adelante", "and above" or similar MUST be null.
- If a value is not present in the document, use null. Do NOT guess.
- taxYear is the taxable year (vigencia) the table applies to, when stated or derivable from the document; otherwise null.
- uvtValueCop is the COP value of one UVT stated in the document, if any.
- tableType must be one of: renta_personas_naturales, retencion_salarios, retencion_por_concepto, ganancias_ocasionales, otro.
- For concept-withholding tables emit kind "withholding_concept" records with filerType declarante|no_declarante|ambos when stated.
- legalBasis should quote the Estatuto Tributario article and/or decree/resolution exactly as stated.`;

export function textExtractionUserPrompt(sourceText: string): string {
  return `Extract all tax table rows from the following PDF text layer.

<document_text>
${sourceText}
</document_text>`;
}

export function visionExtractionUserPrompt(pageCount: number): string {
  return `The attached document contains ${pageCount} scanned page image(s) of a Colombian tax table.
Extract every visible table row. Transcribe numbers exactly as printed, including formats like "1.700,00" and rates like "19%".
For each row include its verbatim label text as sourceEvidence.`;
}

export const currentPromptVersion = PROMPT_VERSION;
