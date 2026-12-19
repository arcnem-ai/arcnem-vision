import type { WorkflowModelOption } from "../contracts/dashboard";

/** Decision adapters the Go runtime can run, keyed by adapter name with the provider each one serves. */
export const DECISION_ADAPTERS: Readonly<Record<string, string>> = {
	openai_decisions: "OPENAI",
};

const WORKER_MODEL_TYPE = new Set(["chat", ""]);

export function getCompatibleWorkerModels(modelCatalog: WorkflowModelOption[]) {
	return modelCatalog.filter((model) => {
		const provider = model.provider.trim().toUpperCase();
		const type = (model.type ?? "").trim().toLowerCase();
		return provider === "OPENAI" && WORKER_MODEL_TYPE.has(type);
	});
}

export function getCompatibleDecisionModels(
	modelCatalog: WorkflowModelOption[],
) {
	return modelCatalog.filter((model) => {
		const adapter = model.decisionAdapter?.trim() ?? "";
		if (!Object.hasOwn(DECISION_ADAPTERS, adapter)) return false;
		return DECISION_ADAPTERS[adapter] === model.provider.trim().toUpperCase();
	});
}
