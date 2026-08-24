import { createWorkflow } from '@mastra/core/workflows';
import { mergedExtractionSchema, workflowResultSchema } from './schemas.js';
import { profilePdfStep } from './steps/profile-pdf.step.js';
import { classifyRouteStep } from './steps/classify-route.step.js';
import { extractNativeStep } from './steps/extract-native.step.js';
import { normalizeTextLlmStep } from './steps/normalize-text-llm.step.js';
import { extractVisionLlmStep } from './steps/extract-vision-llm.step.js';
import { quarantineStep } from './steps/quarantine.step.js';
import { normalizeTaxRecordsStep } from './steps/normalize-tax-records.step.js';
import { validateTaxRecordsStep } from './steps/validate-tax-records.step.js';
import { persistTaxRecordsStep } from './steps/persist-tax-records.step.js';
import { finalizeIngestionStep } from './steps/finalize-ingestion.step.js';

/**
 * Ingestion pipeline: profile -> classify -> route-specific extraction ->
 * normalize -> validate -> persist -> finalize.
 */
export const ingestTaxDocumentWorkflow = createWorkflow({
  id: 'ingest-tax-document',
  inputSchema: profilePdfStep.inputSchema,
  outputSchema: workflowResultSchema,
})
  .then(profilePdfStep)
  .then(classifyRouteStep)
  .branch([
    [async ({ inputData }) => inputData.decision.route === 'native', extractNativeStep],
    [async ({ inputData }) => inputData.decision.route === 'text_llm', normalizeTextLlmStep],
    [async ({ inputData }) => inputData.decision.route === 'vision_llm', extractVisionLlmStep],
    [
      async ({ inputData }) => inputData.decision.route === 'manual_review',
      quarantineStep,
    ],
  ])
  .map(async ({ getStepResult }) =>
    mergedExtractionSchema.parse({
      classify: getStepResult('classify-route'),
      outcome:
        getStepResult('extract-native') ??
        getStepResult('normalize-text-llm') ??
        getStepResult('extract-vision-llm') ??
        getStepResult('quarantine-manual-review'),
    }),
  )
  .then(normalizeTaxRecordsStep)
  .then(validateTaxRecordsStep)
  .then(persistTaxRecordsStep)
  .then(finalizeIngestionStep)
  .commit();
