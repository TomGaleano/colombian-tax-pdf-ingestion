CREATE SCHEMA "app";
--> statement-breakpoint
CREATE TABLE "app"."ingestion_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid,
	"mastra_trace_id" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"selected_route" text,
	"route_confidence" numeric(6, 4),
	"parser_version" text,
	"prompt_version" text,
	"model_name" text,
	"validation_score" numeric(6, 4),
	"record_count" integer DEFAULT 0 NOT NULL,
	"accepted_count" integer DEFAULT 0 NOT NULL,
	"rejected_count" integer DEFAULT 0 NOT NULL,
	"failure_reason" text,
	"review_reasons" jsonb,
	"step_errors" jsonb,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "ingestion_runs_status_check" CHECK ("app"."ingestion_runs"."status" in ('queued', 'running', 'succeeded', 'partial', 'failed', 'manual_review'))
);
--> statement-breakpoint
CREATE TABLE "app"."source_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"filename" text NOT NULL,
	"sha256" text NOT NULL,
	"page_count" integer NOT NULL,
	"file_size_bytes" bigint,
	"storage_reference" text NOT NULL,
	"extraction_route" text NOT NULL,
	"extraction_confidence" numeric(6, 4),
	"metadata" jsonb,
	"ingested_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app"."tax_brackets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tax_table_id" uuid NOT NULL,
	"range_order" integer NOT NULL,
	"income_lower_uvt" numeric(14, 2),
	"income_upper_uvt" numeric(14, 2),
	"income_lower_cop" numeric(16, 2),
	"income_upper_cop" numeric(16, 2),
	"marginal_rate" numeric(8, 6),
	"base_deduction_uvt" numeric(14, 2),
	"formula_text" text,
	"source_page" integer NOT NULL,
	"source_row" text,
	"source_evidence" text NOT NULL,
	"raw_text" text,
	CONSTRAINT "tax_brackets_bounds_non_negative" CHECK (("app"."tax_brackets"."income_lower_uvt" is null or "app"."tax_brackets"."income_lower_uvt" >= 0) and ("app"."tax_brackets"."income_upper_uvt" is null or "app"."tax_brackets"."income_upper_uvt" >= 0)),
	CONSTRAINT "tax_brackets_rate_range" CHECK ("app"."tax_brackets"."marginal_rate" is null or ("app"."tax_brackets"."marginal_rate" >= 0 and "app"."tax_brackets"."marginal_rate" <= 1))
);
--> statement-breakpoint
CREATE TABLE "app"."tax_tables" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"source_key" text NOT NULL,
	"table_type" text NOT NULL,
	"name" text,
	"legal_basis" text,
	"decree_resolucion" text,
	"tax_year" integer,
	"uvt_value_cop" numeric(14, 2),
	"effective_from" date,
	"effective_to" date,
	"superseded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_tables_type_check" CHECK ("app"."tax_tables"."table_type" in ('renta_personas_naturales', 'retencion_salarios', 'retencion_por_concepto', 'ganancias_ocasionales', 'otro'))
);
--> statement-breakpoint
CREATE TABLE "app"."withholding_concepts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tax_table_id" uuid NOT NULL,
	"concept_name" text NOT NULL,
	"concept_code" text,
	"filer_type" text NOT NULL,
	"min_base_uvt" numeric(14, 2),
	"min_base_cop" numeric(16, 2),
	"rate" numeric(8, 6),
	"legal_article" text,
	"source_page" integer NOT NULL,
	"source_row" text,
	"source_evidence" text NOT NULL,
	"raw_text" text,
	CONSTRAINT "withholding_concepts_filer_check" CHECK ("app"."withholding_concepts"."filer_type" in ('declarante', 'no_declarante', 'ambos')),
	CONSTRAINT "withholding_concepts_rate_range" CHECK ("app"."withholding_concepts"."rate" is null or ("app"."withholding_concepts"."rate" >= 0 and "app"."withholding_concepts"."rate" <= 1))
);
--> statement-breakpoint
ALTER TABLE "app"."ingestion_runs" ADD CONSTRAINT "ingestion_runs_document_id_source_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "app"."source_documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."tax_brackets" ADD CONSTRAINT "tax_brackets_tax_table_id_tax_tables_id_fk" FOREIGN KEY ("tax_table_id") REFERENCES "app"."tax_tables"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."tax_tables" ADD CONSTRAINT "tax_tables_document_id_source_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "app"."source_documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."withholding_concepts" ADD CONSTRAINT "withholding_concepts_tax_table_id_tax_tables_id_fk" FOREIGN KEY ("tax_table_id") REFERENCES "app"."tax_tables"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ingestion_runs_document_idx" ON "app"."ingestion_runs" USING btree ("document_id");--> statement-breakpoint
CREATE UNIQUE INDEX "source_documents_sha256_key" ON "app"."source_documents" USING btree ("sha256");--> statement-breakpoint
CREATE UNIQUE INDEX "tax_brackets_natural_key" ON "app"."tax_brackets" USING btree ("tax_table_id","range_order");--> statement-breakpoint
CREATE INDEX "tax_brackets_table_idx" ON "app"."tax_brackets" USING btree ("tax_table_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tax_tables_active_natural_key" ON "app"."tax_tables" USING btree ("document_id","source_key") WHERE superseded_by is null;--> statement-breakpoint
CREATE INDEX "tax_tables_lookup_idx" ON "app"."tax_tables" USING btree ("table_type","tax_year");--> statement-breakpoint
CREATE UNIQUE INDEX "withholding_concepts_natural_key" ON "app"."withholding_concepts" USING btree ("tax_table_id","concept_name","filer_type");--> statement-breakpoint
CREATE INDEX "withholding_concepts_lookup_idx" ON "app"."withholding_concepts" USING btree ("concept_name","filer_type");