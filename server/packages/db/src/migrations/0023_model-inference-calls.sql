CREATE TABLE "model_inference_calls" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"model_id" uuid NOT NULL,
	"job" text NOT NULL,
	"document_id" uuid,
	"agent_graph_run_id" uuid,
	"node_key" text,
	"step_order" integer,
	"status" text NOT NULL,
	"provider_request_id" text,
	"attempts" integer NOT NULL,
	"cold_start" boolean,
	"queue_ms" integer,
	"duration_ms" integer NOT NULL,
	"billed_unit" text,
	"billed_quantity" numeric,
	"cost_usd" numeric,
	"error_code" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "model_inference_calls" ADD CONSTRAINT "model_inference_calls_model_id_models_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."models"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_inference_calls" ADD CONSTRAINT "model_inference_calls_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_inference_calls" ADD CONSTRAINT "model_inference_calls_agent_graph_run_id_agent_graph_runs_id_fk" FOREIGN KEY ("agent_graph_run_id") REFERENCES "public"."agent_graph_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "model_inference_calls_model_id_created_at_idx" ON "model_inference_calls" USING btree ("model_id","created_at");--> statement-breakpoint
CREATE INDEX "model_inference_calls_document_id_idx" ON "model_inference_calls" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "model_inference_calls_agent_graph_run_id_idx" ON "model_inference_calls" USING btree ("agent_graph_run_id");