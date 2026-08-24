import { MastraPlatformExporter, MastraStorageExporter, Observability } from '@mastra/observability';

/**
 * Tracing configuration: spans persist into Mastra runtime storage (queryable
 * in Studio) and stream to the Mastra platform when deployed.
 */
export function createObservability() {
  return new Observability({
    configs: {
      default: {
        serviceName: 'colombian-tax-ingestion',
        exporters: [new MastraStorageExporter(), new MastraPlatformExporter()],
      },
    },
  });
}
