import { sql } from "drizzle-orm";
import {
	type AnyPgColumn,
	check,
	index,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
	unique,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { apikeys, organizations, projects, users } from "./authSchema";
import { models } from "./projectSchema";

export const tools = pgTable(
	"tools",
	{
		id: uuid("id").primaryKey().default(sql`uuidv7()`),
		name: text().notNull(),
		description: text().notNull(),
		inputSchema: jsonb().notNull(),
		outputSchema: jsonb().notNull(),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at")
			.defaultNow()
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull(),
	},
	(t) => [uniqueIndex("tools_name_uidx").on(t.name)],
);

export const agentGraphTemplates = pgTable(
	"agent_graph_templates",
	{
		id: uuid("id").primaryKey().default(sql`uuidv7()`),
		visibility: text().notNull(),
		organizationId: uuid("organization_id").references(() => organizations.id),
		currentVersionId: uuid("current_version_id").references(
			(): AnyPgColumn => agentGraphTemplateVersions.id,
		),
		archivedAt: timestamp("archived_at"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at")
			.defaultNow()
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull(),
	},
	(t) => [
		index("agent_graph_templates_organization_archived_at_idx").on(
			t.organizationId,
			t.archivedAt,
		),
		index("agent_graph_templates_current_version_id_idx").on(
			t.currentVersionId,
		),
		index("agent_graph_templates_visibility_archived_at_idx").on(
			t.visibility,
			t.archivedAt,
		),
	],
);

export const agentGraphTemplateVersions = pgTable(
	"agent_graph_template_versions",
	{
		id: uuid("id").primaryKey().default(sql`uuidv7()`),
		agentGraphTemplateId: uuid("agent_graph_template_id")
			.notNull()
			.references((): AnyPgColumn => agentGraphTemplates.id, {
				onDelete: "cascade",
			}),
		version: integer().notNull(),
		snapshot: jsonb().notNull(),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(t) => [
		uniqueIndex("agent_graph_template_versions_template_version_uidx").on(
			t.agentGraphTemplateId,
			t.version,
		),
	],
);

export const agentGraphs = pgTable(
	"agent_graphs",
	{
		id: uuid("id").primaryKey().default(sql`uuidv7()`),
		name: text().notNull(),
		description: text(),
		entryNode: text().notNull(),
		stateSchema: jsonb(),
		agentGraphTemplateId: uuid("agent_graph_template_id").references(
			() => agentGraphTemplates.id,
		),
		agentGraphTemplateVersionId: uuid(
			"agent_graph_template_version_id",
		).references(() => agentGraphTemplateVersions.id),
		organizationId: uuid("organization_id")
			.notNull()
			.references(() => organizations.id, {
				onDelete: "cascade",
			}),
		archivedAt: timestamp("archived_at"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at")
			.defaultNow()
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull(),
	},
	(t) => [
		index("agent_graphs_organization_archived_at_idx").on(
			t.organizationId,
			t.archivedAt,
		),
		index("agent_graphs_template_id_idx").on(t.agentGraphTemplateId),
		index("agent_graphs_template_version_id_idx").on(
			t.agentGraphTemplateVersionId,
		),
	],
);

export const agentGraphNodes = pgTable(
	"agent_graph_nodes",
	{
		id: uuid("id").primaryKey().default(sql`uuidv7()`),
		nodeKey: text().notNull(),
		nodeType: text().notNull(),
		inputKey: text(),
		outputKey: text(),
		config: jsonb().notNull().default("{}"),
		agentGraphId: uuid("agent_graph_id")
			.notNull()
			.references(() => agentGraphs.id, { onDelete: "cascade" }),
		modelId: uuid("model_id").references(() => models.id),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at")
			.defaultNow()
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull(),
	},
	(t) => [
		unique().on(t.agentGraphId, t.nodeKey),
		index("agent_graph_nodes_model_id_idx").on(t.modelId),
	],
);

export const agentGraphNodeTools = pgTable(
	"agent_graph_node_tools",
	{
		id: uuid("id").primaryKey().default(sql`uuidv7()`),
		agentGraphNodeId: uuid("agent_graph_node_id")
			.notNull()
			.references(() => agentGraphNodes.id, { onDelete: "cascade" }),
		toolId: uuid("tool_id")
			.notNull()
			.references(() => tools.id),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at")
			.defaultNow()
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull(),
	},
	(t) => [
		unique("agent_graph_node_tools_node_tool_unique").on(
			t.agentGraphNodeId,
			t.toolId,
		),
		index("agent_graph_node_tools_tool_id_idx").on(t.toolId),
	],
);

export const agentGraphEdges = pgTable(
	"agent_graph_edges",
	{
		id: uuid("id").primaryKey().default(sql`uuidv7()`),
		fromNode: text().notNull(),
		toNode: text().notNull(),
		agentGraphId: uuid("agent_graph_id")
			.notNull()
			.references(() => agentGraphs.id, { onDelete: "cascade" }),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at")
			.defaultNow()
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull(),
	},
	(t) => [
		uniqueIndex("agent_graph_edges_graph_from_to_uidx").on(
			t.agentGraphId,
			t.fromNode,
			t.toNode,
		),
		index("agent_graph_edges_graph_to_node_idx").on(t.agentGraphId, t.toNode),
		check("agent_graph_edges_from_not_end", sql`${t.fromNode} <> 'END'`),
		check("agent_graph_edges_no_self_ref", sql`${t.fromNode} <> ${t.toNode}`),
	],
);

export const agentGraphRuns = pgTable(
	"agent_graph_runs",
	{
		id: uuid("id").primaryKey().default(sql`uuidv7()`),
		agentGraphId: uuid("agent_graph_id")
			.notNull()
			.references(() => agentGraphs.id, { onDelete: "cascade" }),
		projectId: uuid("project_id").references(() => projects.id, {
			onDelete: "set null",
		}),
		apiKeyId: uuid("api_key_id").references(() => apikeys.id),
		idempotencyActor: text("idempotency_actor"),
		idempotencyKey: text("idempotency_key"),
		idempotencyRequestHash: text("idempotency_request_hash"),
		idempotencyResponse: jsonb("idempotency_response"),
		status: text().notNull().default("running"),
		graphSnapshot: jsonb("graph_snapshot"),
		graphSnapshotHash: text("graph_snapshot_hash"),
		initialState: jsonb("initial_state"),
		finalState: jsonb("final_state"),
		error: text(),
		// Why a provider did not do its work, when a person can act on it:
		// key_refused, no_credit, model_missing or provider_down. The agents write it
		// from models/shared/providers, with the provider and the name of the
		// environment variable of its key, never the key.
		failureReason: text("failure_reason"),
		failureProvider: text("failure_provider"),
		failureKeySetting: text("failure_key_setting"),
		// When the run was accepted. A run can wait long before its graph starts.
		startedAt: timestamp("started_at").defaultNow().notNull(),
		// When the graph first started; null while the run is queued.
		runningAt: timestamp("running_at"),
		finishedAt: timestamp("finished_at"),
	},
	(t) => [
		index("agent_graph_runs_graph_id_idx").on(t.agentGraphId),
		index("agent_graph_runs_project_id_idx").on(t.projectId),
		index("agent_graph_runs_status_idx").on(t.status),
		// The runs of a document. A service execution names its documents in scope, and
		// an upload run in document_id.
		index("agent_graph_runs_document_id_idx").on(
			sql`coalesce(${t.initialState} #>> '{scope,documentIds,0}', ${t.initialState} ->> 'document_id')`,
		),
		uniqueIndex("agent_graph_runs_api_key_idempotency_key_uidx")
			.on(t.apiKeyId, t.idempotencyKey)
			.where(sql`${t.idempotencyKey} is not null`),
		uniqueIndex("agent_graph_runs_actor_project_idempotency_uidx")
			.on(t.idempotencyActor, t.projectId, t.idempotencyKey)
			.where(
				sql`${t.idempotencyActor} is not null and ${t.idempotencyKey} is not null`,
			),
		check(
			"agent_graph_runs_idempotency_fields_together",
			sql`(
				${t.idempotencyKey} is null and
				${t.idempotencyActor} is null and
				${t.idempotencyRequestHash} is null and
				${t.idempotencyResponse} is null
			) or (
				${t.idempotencyKey} is not null and
				((${t.apiKeyId} is not null and ${t.idempotencyActor} is null) or
				 (${t.apiKeyId} is null and ${t.idempotencyActor} is not null)) and
				${t.idempotencyRequestHash} is not null and
				${t.idempotencyResponse} is not null
			)`,
		),
		check(
			"agent_graph_runs_finished_after_started",
			sql`${t.finishedAt} is null or ${t.finishedAt} >= ${t.startedAt}`,
		),
	],
);

// What a person said about the result of a run: right, or wrong and what would be
// right. The state of the run stays what it was. A review that was taken back
// keeps its row with undone_at, so a run has at most one review that stands. Only
// the API uses this table, so the agents cannot overwrite a review.
export const agentGraphRunReviews = pgTable(
	"agent_graph_run_reviews",
	{
		id: uuid("id").primaryKey().default(sql`uuidv7()`),
		runId: uuid("run_id")
			.notNull()
			.references(() => agentGraphRuns.id, { onDelete: "cascade" }),
		// Null when the person's account is gone.
		userId: uuid("user_id").references(() => users.id, {
			onDelete: "set null",
		}),
		// right or wrong. Every review from before this column said right.
		verdict: text().notNull().default("right"),
		note: text(),
		correctAnswer: text("correct_answer"),
		// What the person judged, as it was shown: the answer, its question, and the
		// step and the model that gave it. A later edit of the workflow changes how
		// an old run reads. Null when the run had none, and in older reviews.
		answer: text(),
		question: text(),
		nodeKey: text("node_key"),
		modelProvider: text("model_provider"),
		modelName: text("model_name"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		undoneAt: timestamp("undone_at"),
		undoneByUserId: uuid("undone_by_user_id").references(() => users.id, {
			onDelete: "set null",
		}),
	},
	(t) => [
		uniqueIndex("agent_graph_run_reviews_standing_run_id_uidx")
			.on(t.runId)
			.where(sql`${t.undoneAt} is null`),
		// The rows that go with a deleted run, also those that were taken back.
		index("agent_graph_run_reviews_run_id_idx").on(t.runId),
	],
);

export const agentGraphRunSteps = pgTable(
	"agent_graph_run_steps",
	{
		id: uuid("id").primaryKey().default(sql`uuidv7()`),
		runId: uuid("run_id")
			.notNull()
			.references(() => agentGraphRuns.id, { onDelete: "cascade" }),
		nodeKey: text().notNull(),
		stepOrder: integer("step_order").notNull(),
		stateDelta: jsonb("state_delta"),
		startedAt: timestamp("started_at").defaultNow().notNull(),
		finishedAt: timestamp("finished_at"),
	},
	(t) => [
		uniqueIndex("agent_graph_run_steps_run_id_step_order_uidx").on(
			t.runId,
			t.stepOrder,
		),
		check("agent_graph_run_steps_step_order_positive", sql`${t.stepOrder} > 0`),
		check(
			"agent_graph_run_steps_finished_after_started",
			sql`${t.finishedAt} is null or ${t.finishedAt} >= ${t.startedAt}`,
		),
	],
);
