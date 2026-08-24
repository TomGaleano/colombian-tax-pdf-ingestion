import { z } from 'zod';
import { registerApiRoute } from '@mastra/core/server';
import { TABLE_TYPES } from '../../domain/constants/taxonomy.js';
import { createAppDb } from '../../infrastructure/database/app-db.js';
import {
  getActiveTaxTableById,
  getSourceDocumentById,
  listBracketsForTable,
  listActiveTaxTables,
} from '../../infrastructure/database/repositories/tax-table.repository.js';
import { wrapApiRoute } from '../middleware/error-handler.middleware.js';
import { ApiValidationError } from '../middleware/error-handler.middleware.js';
import {
  mapTaxTableDetail,
  mapTaxTableRow,
  paginatedResponse,
  paginationSchema,
  parseParams,
  parseQuery,
} from './route-helpers.js';

const uuidParam = z.object({ tableId: z.uuid() });

const listQuerySchema = paginationSchema.extend({
  table_type: z.enum(TABLE_TYPES).optional(),
  tax_year: z.coerce.number().int().min(1990).max(2100).optional(),
});

/**
 * GET /v1/tax-tables - list active tables with optional filters.
 */
const listTaxTablesRouteRaw = registerApiRoute('/v1/tax-tables', {
  method: 'GET',
  requiresAuth: false,
  openapi: {
    summary: 'List active tax tables',
    tags: ['Tax Tables'],
    parameters: [
      { name: 'table_type', in: 'query', schema: { type: 'string', enum: [...TABLE_TYPES] } },
      { name: 'tax_year', in: 'query', schema: { type: 'integer' } },
      { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, default: 1 } },
      { name: 'page_size', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
    ],
    responses: {
      200: { description: 'Paginated list of active tax tables' },
      400: { description: 'Invalid filter values' },
    },
  },
  handler: async c => {
    const query = await parseQuery(c, listQuerySchema);
    const db = createAppDb();
    const { rows, total } = await listActiveTaxTables(
      db,
      { tableType: query.table_type, taxYear: query.tax_year },
      query.page,
      query.page_size,
    );
    return c.json(paginatedResponse(rows.map(mapTaxTableRow), { page: query.page, pageSize: query.page_size }, total));
  },
});

export const listTaxTablesRoute = wrapApiRoute(listTaxTablesRouteRaw);


/**
 * GET /v1/tax-tables/:tableId - single active table with document provenance.
 */
const getTaxTableRouteRaw = registerApiRoute('/v1/tax-tables/:tableId', {
  method: 'GET',
  requiresAuth: false,
  openapi: {
    summary: 'Get a tax table by id',
    tags: ['Tax Tables'],
    responses: {
      200: { description: 'Active tax table with provenance' },
      400: { description: 'Invalid id' },
      404: { description: 'Not found' },
    },
  },
  handler: async c => {
    const { tableId } = await parseParams(c, uuidParam);
    const db = createAppDb();
    const table = await getActiveTaxTableById(db, tableId);
    if (!table) throw new ApiValidationError('Tax table not found', 404);
    const [brackets, document] = await Promise.all([
      listBracketsForTable(db, table.id),
      getSourceDocumentById(db, table.documentId),
    ]);
    return c.json(mapTaxTableDetail(table, brackets, document));
  },
});

export const getTaxTableRoute = wrapApiRoute(getTaxTableRouteRaw);


/**
 * GET /v1/tax-tables/:tableId/brackets - bracket rows ordered by range_order.
 */
const listTaxTableBracketsRouteRaw = registerApiRoute('/v1/tax-tables/:tableId/brackets', {
  method: 'GET',
  requiresAuth: false,
  openapi: {
    summary: 'List brackets of a tax table',
    tags: ['Tax Tables'],
    responses: {
      200: { description: 'Ordered bracket rows with source evidence' },
      400: { description: 'Invalid id' },
      404: { description: 'Table not found' },
    },
  },
  handler: async c => {
    const { tableId } = await parseParams(c, uuidParam);
    const db = createAppDb();
    const table = await getActiveTaxTableById(db, tableId);
    if (!table) throw new ApiValidationError('Tax table not found', 404);
    const brackets = await listBracketsForTable(db, table.id);
    return c.json({
      data: brackets.map(b => ({
        id: b.id,
        rangeOrder: b.rangeOrder,
        incomeLowerUvt: b.incomeLowerUvt === null ? null : Number(b.incomeLowerUvt),
        incomeUpperUvt: b.incomeUpperUvt === null ? null : Number(b.incomeUpperUvt),
        incomeLowerCop: b.incomeLowerCop === null ? null : Number(b.incomeLowerCop),
        incomeUpperCop: b.incomeUpperCop === null ? null : Number(b.incomeUpperCop),
        marginalRate: b.marginalRate === null ? null : Number(b.marginalRate),
        baseDeductionUvt: b.baseDeductionUvt === null ? null : Number(b.baseDeductionUvt),
        formulaText: b.formulaText,
        rawText: b.rawText,
        source: {
          page: b.sourcePage,
          row: b.sourceRow,
          evidence: b.sourceEvidence,
        },
      })),
      pagination: { page: 1, pageSize: brackets.length, total: brackets.length },
    });
  },
});

export const listTaxTableBracketsRoute = wrapApiRoute(listTaxTableBracketsRouteRaw);

