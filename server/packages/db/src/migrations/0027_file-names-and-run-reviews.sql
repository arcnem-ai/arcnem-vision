CREATE TABLE "agent_graph_run_reviews" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"run_id" uuid NOT NULL,
	"user_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "file_name" text;--> statement-breakpoint
ALTER TABLE "presigned_uploads" ADD COLUMN "file_name" text;--> statement-breakpoint
ALTER TABLE "agent_graph_run_reviews" ADD CONSTRAINT "agent_graph_run_reviews_run_id_agent_graph_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_graph_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_graph_run_reviews" ADD CONSTRAINT "agent_graph_run_reviews_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_graph_run_reviews_run_id_uidx" ON "agent_graph_run_reviews" USING btree ("run_id");