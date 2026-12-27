ALTER TABLE "document_ocr_results" ADD COLUMN "findings" jsonb;--> statement-breakpoint
ALTER TABLE "document_ocr_results" ADD COLUMN "agent_graph_run_id" uuid;--> statement-breakpoint
ALTER TABLE "document_segmentations" ADD COLUMN "findings" jsonb;--> statement-breakpoint
ALTER TABLE "document_segmentations" ADD COLUMN "agent_graph_run_id" uuid;--> statement-breakpoint
ALTER TABLE "document_ocr_results" ADD CONSTRAINT "document_ocr_results_agent_graph_run_id_agent_graph_runs_id_fk" FOREIGN KEY ("agent_graph_run_id") REFERENCES "public"."agent_graph_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_segmentations" ADD CONSTRAINT "document_segmentations_agent_graph_run_id_agent_graph_runs_id_fk" FOREIGN KEY ("agent_graph_run_id") REFERENCES "public"."agent_graph_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_graph_runs_document_id_idx" ON "agent_graph_runs" USING btree (coalesce("initial_state" #>> '{scope,documentIds,0}', "initial_state" ->> 'document_id'));--> statement-breakpoint
CREATE INDEX "document_ocr_results_agent_graph_run_id_idx" ON "document_ocr_results" USING btree ("agent_graph_run_id");--> statement-breakpoint
CREATE INDEX "document_segmentations_agent_graph_run_id_idx" ON "document_segmentations" USING btree ("agent_graph_run_id");