import { z } from 'zod';
import { registerApiRoute } from '@mastra/core/server';
import { FILER_TYPES } from '../../domain/constants/taxonomy.js';
import { createAppDb } from '../../infrastructure/database/app-db.js';
import { listActiveWithholdingConcepts } from '../../infrastructure/database/repositories/tax-table.repository.js';
import { wrapApiRoute } from '../middleware/error-handler.middleware.js';
import {
  mapConceptJoinedRow,
  paginatedResponse,
  paginationSchema,
  parseQuery,
} from './route-helpers.js';

const listQuerySchema = paginationSchema.extend({
  concept_name: z.string().trim().min(1).optional(),
  filer_type: z.enum(FILER_TYPES).optional(),
  tax_year: z.coerce.number().int().min(1990).max(2100).optional(),
});

/**
 * GET /v1/withholding-concepts - concept-based withholding rows with provenance.
 */
const listWithholdingConceptsRouteRaw = registerApiRoute('/v1/withholding-concepts', {
  method: 'GET',
  requiresAuth: false,
  openapi: {
    summary: 'List withholding concepts',
    tags: ['Withholding Concepts'],
    parameters: [
      { name: 'concept_name', in: 'query', schema: { type: 'string' }, description: 'Case-insensitive substring match' },
      { name: 'filer_type', in: 'query', schema: { type: 'string', enum: [...FILER_TYPES] } },
      { name: 'tax_year', in: 'query', schema: { type: 'integer' } },
      { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, default: 1 } },
      { name: 'page_size', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
    ],
    responses: {
      200: { description: 'Paginated withholding concepts' },
      400: { description: 'Invalid filter values' },
    },
  },
  handler: async c => {
    const query = await parseQuery(c, listQuerySchema);
    const db = createAppDb();
    const { rows, total } = await listActiveWithholdingConcepts(
      db,
      {
        conceptName: query.concept_name,
        filerType: query.filer_type,
        taxYear: query.tax_year,
      },
      query.page,
      query.page_size,
    );
    return c.json(
      paginatedResponse(rows.map(mapConceptJoinedRow), { page: query.page, pageSize: query.page_size }, total),
    );
  },
});

export const listWithholdingConceptsRoute = wrapApiRoute(listWithholdingConceptsRouteRaw);

