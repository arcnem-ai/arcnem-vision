import type { PGDB } from "@arcnem-vision/db/server";
import { toToolOption } from "./serializers";

function readDecisionAdapter(config: unknown): string | null {
	if (!config || typeof config !== "object" || Array.isArray(config)) {
		return null;
	}
	const adapter = (config as Record<string, unknown>).decision_adapter;
	return typeof adapter === "string" ? adapter : null;
}

export async function loadDashboardCatalog(db: PGDB) {
	const modelRows = await db.query.models.findMany({
		columns: {
			id: true,
			provider: true,
			name: true,
			version: true,
			type: true,
			config: true,
		},
		orderBy: (row, { asc }) => [asc(row.provider), asc(row.name)],
	});
	const toolRows = await db.query.tools.findMany({
		columns: {
			id: true,
			name: true,
			description: true,
			inputSchema: true,
			outputSchema: true,
		},
		orderBy: (row, { asc }) => [asc(row.name)],
	});

	const modelCatalog = modelRows.map((model) => ({
		id: model.id,
		provider: model.provider,
		name: model.name,
		type: model.type,
		label: `${model.provider} / ${model.name}`,
		decisionAdapter: readDecisionAdapter(model.config),
	}));
	const modelLabelById = new Map(
		modelCatalog.map((model) => [model.id, model.label] as const),
	);
	const toolCatalog = toolRows.map((tool) => toToolOption(tool));
	const toolOptionById = new Map(
		toolCatalog.map((tool) => [tool.id, tool] as const),
	);
	const executionModelCatalog = modelRows.map((model) => ({
		provider: model.provider,
		name: model.name,
		version: model.version ?? "",
		type: model.type,
	}));

	return {
		modelCatalog,
		modelLabelById,
		toolCatalog,
		toolOptionById,
		executionModelCatalog,
	};
}
