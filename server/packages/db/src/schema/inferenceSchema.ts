import { sql } from "drizzle-orm";
import {
	boolean,
	index,
	integer,
	numeric,
	pgTable,
	text,
	timestamp,
	uuid,
} from "drizzle-orm/pg-core";
import { agentGraphRuns } from "./agentGraphSchemas";
import { documents, models } from "./projectSchema";

// One row for each call of an image model by the MCP tools, also when it failed.
// It never holds the image, a link, a key or the result. A call was made and
// maybe paid for, so its row outlives its document and its run.
export const modelInferenceCalls = pgTable(
	"model_inference_calls",
	{
		id: uuid("id").primaryKey().default(sql`uuidv7()`),
		modelId: uuid("model_id")
			.notNull()
			.references(() => models.id, { onDelete: "restrict" }),
		// segmentation | ocr | embedding
		job: text("job").notNull(),
		documentId: uuid("document_id").references(() => documents.id, {
			onDelete: "set null",
		}),
		// The run and its step that made the call, when a workflow made it.
		agentGraphRunId: uuid("agent_graph_run_id").references(
			() => agentGraphRuns.id,
			{ onDelete: "set null" },
		),
		nodeKey: text("node_key"),
		stepOrder: integer("step_order"),
		// succeeded | failed
		status: text("status").notNull(),
		// The host's own name of the job; null when it accepted or names none.
		providerRequestId: text("provider_request_id"),
		// 1 and one more for each request to the host that was repeated.
		attempts: integer("attempts").notNull(),
		// Null when the host does not say.
		coldStart: boolean("cold_start"),
		queueMs: integer("queue_ms"),
		// From the first request to the host's answer, with waits and repeats.
		durationMs: integer("duration_ms").notNull(),
		// What the host bills, such as second; null when that is not known.
		billedUnit: text("billed_unit"),
		billedQuantity: numeric("billed_quantity", { mode: "number" }),
		// An estimate from the model's config.price, never the host's invoice.
		costUsd: numeric("cost_usd", { mode: "number" }),
		// An HTTP status or a fixed word, never the host's own text.
		errorCode: text("error_code"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(t) => [
		index("model_inference_calls_model_id_created_at_idx").on(
			t.modelId,
			t.createdAt,
		),
		index("model_inference_calls_document_id_idx").on(t.documentId),
		index("model_inference_calls_agent_graph_run_id_idx").on(t.agentGraphRunId),
	],
);
