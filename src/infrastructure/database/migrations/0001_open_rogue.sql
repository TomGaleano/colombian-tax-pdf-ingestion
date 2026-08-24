DROP INDEX "app"."tax_tables_active_natural_key";--> statement-breakpoint
ALTER TABLE "app"."tax_tables" ADD COLUMN "is_active" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "tax_tables_active_natural_key" ON "app"."tax_tables" USING btree ("document_id","source_key") WHERE is_active = 1;