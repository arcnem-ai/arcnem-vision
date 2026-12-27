DROP INDEX "agent_graph_edges_graph_id_idx";--> statement-breakpoint
DROP INDEX "agent_graph_edges_graph_from_node_idx";--> statement-breakpoint
DROP INDEX "agent_graph_node_tools_graph_node_id_idx";--> statement-breakpoint
DROP INDEX "agent_graph_run_steps_run_id_idx";--> statement-breakpoint
DROP INDEX "agent_graph_run_steps_run_id_order_idx";--> statement-breakpoint
DROP INDEX "agent_graph_template_versions_template_id_idx";--> statement-breakpoint
DROP INDEX "agent_graph_templates_organization_id_idx";--> statement-breakpoint
DROP INDEX "agent_graphs_organization_id_idx";--> statement-breakpoint
DROP INDEX "invitations_organizationId_idx";--> statement-breakpoint
DROP INDEX "members_organizationId_idx";--> statement-breakpoint
DROP INDEX "organizations_slug_uidx";--> statement-breakpoint
DROP INDEX "projects_organizationId_idx";--> statement-breakpoint
DROP INDEX "sessions_token_idx";--> statement-breakpoint
DROP INDEX "verifications_identifier_idx";--> statement-breakpoint
DROP INDEX "oauth_client_resources_client_id_idx";--> statement-breakpoint
DROP INDEX "document_ocr_results_document_id_idx";--> statement-breakpoint
DROP INDEX "document_segmentations_source_document_id_idx";--> statement-breakpoint
DROP INDEX "documents_organization_id_idx";--> statement-breakpoint
DROP INDEX "documents_api_key_id_idx";--> statement-breakpoint
ALTER TABLE "document_ocr_results" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "document_segmentations" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
CREATE UNIQUE INDEX "document_ocr_results_document_idempotency_key_uidx" ON "document_ocr_results" USING btree ("document_id","idempotency_key") WHERE "document_ocr_results"."idempotency_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "document_segmentations_document_idempotency_key_uidx" ON "document_segmentations" USING btree ("source_document_id","idempotency_key") WHERE "document_segmentations"."idempotency_key" is not null;