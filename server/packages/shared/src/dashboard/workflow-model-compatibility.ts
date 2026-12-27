import type { WorkflowModelOption } from "../contracts/dashboard";

/** Decision adapters the Go runtime can run, keyed by adapter name with the provider each one serves. */
export const DECISION_ADAPTERS: Readonly<Record<string, string>> = {
	openai_decisions: "OPENAI",
	typesafe_systemone: "TYPESAFE",
	google_decisions: "GOOGLE",
};

/** Providers whose chat models the Go runtime can run in worker and supervisor nodes. */
const WORKER_MODEL_PROVIDERS = new Set([
	"OPENAI",
	"ANTHROPIC",
	"GOOGLE",
	"OPENROUTER",
]);

const WORKER_MODEL_TYPE = new Set(["chat", ""]);

export function getCompatibleWorkerModels(modelCatalog: WorkflowModelOption[]) {
	return modelCatalog.filter((model) => {
		const provider = model.provider.trim().toUpperCase();
		const type = (model.type ?? "").trim().toLowerCase();
		return WORKER_MODEL_PROVIDERS.has(provider) && WORKER_MODEL_TYPE.has(type);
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

/** Whether a decision model is one of TypeSafe's Jev models, which need extra guidance. */
export function isJevDecisionModel(model: WorkflowModelOption) {
	return model.decisionAdapter?.trim() === "typesafe_systemone";
}
