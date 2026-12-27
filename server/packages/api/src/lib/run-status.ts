// agent_graph_runs.status is text; these are the values that mean the run has
// not finished. A service execution waits as queued until the agents start
// its graph, then becomes running.
export const ACTIVE_RUN_STATUSES = new Set(["queued", "running"]);

export function isActiveRunStatus(status: string) {
	return ACTIVE_RUN_STATUSES.has(status);
}
