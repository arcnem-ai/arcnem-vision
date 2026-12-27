import type { DashboardData } from "@/features/dashboard/types";

/** What can read a new picture. A template becomes a workflow when it is first used. */
export type Reader = {
	id: string;
	kind: "workflow" | "template";
	name: string;
	description: string | null;
};

/** The workflows, or the templates while there is no workflow yet. */
export function listReaders({
	workflows,
	workflowTemplates,
}: Pick<DashboardData, "workflows" | "workflowTemplates">): Reader[] {
	const toReaders = (
		kind: Reader["kind"],
		items: Array<Omit<Reader, "kind"> & { archivedAt: string | null }>,
	) =>
		items
			.filter((item) => !item.archivedAt)
			.map(({ id, name, description }) => ({ id, kind, name, description }));
	const own = toReaders("workflow", workflows);
	return own.length > 0 ? own : toReaders("template", workflowTemplates);
}
