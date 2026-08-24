ALTER TABLE "app"."ingestion_runs" ADD COLUMN "run_kind" text DEFAULT 'single' NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."ingestion_runs" ADD COLUMN "batch_id" uuid;--> statement-breakpoint
ALTER TABLE "app"."ingestion_runs" ADD COLUMN "batch_concurrency" integer;--> statement-breakpoint
ALTER TABLE "app"."ingestion_runs" ADD CONSTRAINT "ingestion_runs_batch_id_ingestion_runs_id_fk" FOREIGN KEY ("batch_id") REFERENCES "app"."ingestion_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ingestion_runs_batch_idx" ON "app"."ingestion_runs" USING btree ("batch_id");--> statement-breakpoint
ALTER TABLE "app"."ingestion_runs" ADD CONSTRAINT "ingestion_runs_kind_check" CHECK ("app"."ingestion_runs"."run_kind" in ('single', 'batch', 'batch_item'));