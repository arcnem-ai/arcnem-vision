DROP INDEX "agent_graph_run_reviews_run_id_uidx";--> statement-breakpoint
ALTER TABLE "agent_graph_run_reviews" ADD COLUMN "verdict" text DEFAULT 'right' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_graph_run_reviews" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "agent_graph_run_reviews" ADD COLUMN "correct_answer" text;--> statement-breakpoint
ALTER TABLE "agent_graph_run_reviews" ADD COLUMN "answer" text;--> statement-breakpoint
ALTER TABLE "agent_graph_run_reviews" ADD COLUMN "question" text;--> statement-breakpoint
ALTER TABLE "agent_graph_run_reviews" ADD COLUMN "node_key" text;--> statement-breakpoint
ALTER TABLE "agent_graph_run_reviews" ADD COLUMN "model_provider" text;--> statement-breakpoint
ALTER TABLE "agent_graph_run_reviews" ADD COLUMN "model_name" text;--> statement-breakpoint
ALTER TABLE "agent_graph_run_reviews" ADD COLUMN "undone_at" timestamp;--> statement-breakpoint
ALTER TABLE "agent_graph_run_reviews" ADD COLUMN "undone_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_graph_run_reviews" ADD CONSTRAINT "agent_graph_run_reviews_undone_by_user_id_users_id_fk" FOREIGN KEY ("undone_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_graph_run_reviews_standing_run_id_uidx" ON "agent_graph_run_reviews" USING btree ("run_id") WHERE "agent_graph_run_reviews"."undone_at" is null;--> statement-breakpoint
CREATE INDEX "agent_graph_run_reviews_run_id_idx" ON "agent_graph_run_reviews" USING btree ("run_id");