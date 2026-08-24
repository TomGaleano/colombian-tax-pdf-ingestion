import { z } from 'zod';
import { ApiValidationError } from '../middleware/error-handler.middleware.js';
import type {
  SourceDocumentRow,
  TaxBracketRow,
  TaxTableRow,
  WithholdingConceptRow,
} from '../../infrastructure/database/schema/index.js';

interface RequestContextLike {
  json(body: unknown, status?: number): Response;
  req: {
    json(): Promise<unknown>;
    query(): Record<string, string>;
    param?(): Record<string, string>;
  };
}

export async function parseJsonBody<T extends z.ZodType>(
  c: RequestContextLike,
  schema: T,
): Promise<z.infer<T>> {
  return parseWith(schema, () => c.req.json(), 'request body');
}

export function parseQuery<T extends z.ZodType>(
  c: RequestContextLike,
  schema: T,
): Promise<z.infer<T>> {
  return parseWith(schema, () => Promise.resolve(c.req.query()), 'query parameters');
}

export function parseParams<T extends z.ZodType>(
  c: RequestContextLike,
  schema: T,
): Promise<z.infer<T>> {
  return parseWith(
    schema,
    () => Promise.resolve(c.req.param?.() ?? {}),
    'path parameters',
  );
}

export async function parseWith<T extends z.ZodType>(
  schema: T,
  supplier: () => Promise<unknown>,
  what: string,
): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    raw = await supplier();
  } catch {
    throw new ApiValidationError(`Invalid or missing JSON in ${what}`);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new ApiValidationError(
      `Invalid ${what}`,
      400,
      parsed.error.issues.map(i => ({ path: i.path.join('.'), message: i.message })),
    );
  }
  return parsed.data;
}

export interface PaginationParams {
  page: number;
  pageSize: number;
}

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(50),
});

export function paginatedResponse<T>(
  data: T[],
  { page, pageSize }: PaginationParams,
  total: number,
) {
  return { data, pagination: { page, pageSize, total } };
}

/* ---------------------------------- mappers ---------------------------------- */

export function mapTaxTableRow(row: TaxTableRow) {
  return {
    id: row.id,
    documentId: row.documentId,
    tableType: row.tableType,
    name: row.name,
    legalBasis: row.legalBasis,
    decreeResolucion: row.decreeResolucion,
    taxYear: row.taxYear,
    uvtValueCop: row.uvtValueCop === null ? null : Number(row.uvtValueCop),
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    isActive: row.isActive === 1,
  };
}

export interface ConceptJoinedRow {
  concept: WithholdingConceptRow;
  table: TaxTableRow;
}

export function mapConceptJoinedRow(row: ConceptJoinedRow) {
  return {
    id: row.concept.id,
    taxTableId: row.concept.taxTableId,
    tableType: row.table.tableType,
    taxYear: row.table.taxYear,
    conceptName: row.concept.conceptName,
    conceptCode: row.concept.conceptCode,
    filerType: row.concept.filerType,
    minimumBaseUvt: row.concept.minBaseUvt === null ? null : Number(row.concept.minBaseUvt),
    minimumBaseCop: row.concept.minBaseCop === null ? null : Number(row.concept.minBaseCop),
    rate: row.concept.rate === null ? null : Number(row.concept.rate),
    legalArticle: row.concept.legalArticle,
    legalBasis: row.table.legalBasis,
    source: {
      documentId: row.table.documentId,
      page: row.concept.sourcePage,
      evidence: row.concept.sourceEvidence,
    },
  };
}

export interface BracketJoinedRow {
  bracket: TaxBracketRow;
  table: TaxTableRow;
  document?: SourceDocumentRow | null;
}

export function mapTaxTableDetail(
  table: TaxTableRow,
  brackets: TaxBracketRow[],
  document: SourceDocumentRow | null,
) {
  return {
    ...mapTaxTableRow(table),
    sourceDocument: document
      ? {
          id: document.id,
          filename: document.filename,
          sha256: document.sha256,
          pageCount: document.pageCount,
          extractionRoute: document.extractionRoute,
        }
      : null,
    brackets: brackets.map(b => ({
      id: b.id,
      rangeOrder: b.rangeOrder,
      filingStatus: b.filingStatus,
      incomeLowerUvt: b.incomeLowerUvt === null ? null : Number(b.incomeLowerUvt),
      incomeUpperUvt: b.incomeUpperUvt === null ? null : Number(b.incomeUpperUvt),
      incomeLowerCop: b.incomeLowerCop === null ? null : Number(b.incomeLowerCop),
      incomeUpperCop: b.incomeUpperCop === null ? null : Number(b.incomeUpperCop),
      marginalRate: b.marginalRate === null ? null : Number(b.marginalRate),
      baseDeductionUvt: b.baseDeductionUvt === null ? null : Number(b.baseDeductionUvt),
      formulaText: b.formulaText,
      source: {
        page: b.sourcePage,
        row: b.sourceRow,
        evidence: b.sourceEvidence,
      },
    })),
  };
}
