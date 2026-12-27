import type { PGDB } from "@arcnem-vision/db/server";
import type { WorkflowAgreement } from "@arcnem-vision/shared";
import { sql } from "drizzle-orm";
import { humanize } from "./labels";
import { inUTC } from "./list-results";

/** How often people agreed, for each version, step and model of each workflow. */
export async function listAgreements(
	db: PGDB,
	organizationId: string,
): Promise<WorkflowAgreement[]> {
	const { rows } = await db.execute<{
		workflow_id: string;
		version: string | null;
		version_since: string;
		node_key: string | null;
		model: string | null;
		right: number;
		wrong: number;
	}>(sql`
		SELECT said.workflow_id, said.version, ${inUTC(sql`first.started_at`)} AS version_since,
			said.node_key, said.model, said.right, said.wrong
		FROM (
			SELECT run.agent_graph_id AS workflow_id, run.graph_snapshot_hash AS version,
				review.node_key, review.model_provider || ' / ' || review.model_name AS model,
				(count(*) FILTER (WHERE review.verdict = 'right'))::int AS right,
				(count(*) FILTER (WHERE review.verdict = 'wrong'))::int AS wrong
			FROM agent_graphs graph
			JOIN agent_graph_runs run ON run.agent_graph_id = graph.id
			JOIN agent_graph_run_reviews review ON review.run_id = run.id
			WHERE graph.organization_id = ${organizationId} AND review.undone_at IS NULL
			GROUP BY 1, 2, 3, 4
		) said
		CROSS JOIN LATERAL (
			SELECT min(run.started_at) AS started_at
			FROM agent_graph_runs run
			WHERE run.agent_graph_id = said.workflow_id
				AND run.graph_snapshot_hash IS NOT DISTINCT FROM said.version
		) first
		ORDER BY said.version IS NULL, first.started_at DESC, said.right + said.wrong DESC,
			said.node_key, said.model`);
	return rows.map((row) => ({
		workflowId: row.workflow_id,
		version: row.version,
		versionSince: new Date(row.version_since).toISOString(),
		step: row.node_key && humanize(row.node_key),
		model: row.model,
		right: row.right,
		wrong: row.wrong,
	}));
}
