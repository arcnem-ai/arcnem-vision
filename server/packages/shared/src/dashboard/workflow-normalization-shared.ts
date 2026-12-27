import type { WorkflowNodeConfig } from "../contracts/dashboard";

export const NODE_KEY_PATTERN = /^[a-zA-Z0-9._:-]+$/;
export const STATE_KEY_PATTERN = /^[a-zA-Z0-9._:-]+$/;

export const WORKFLOW_NODE_TYPES = new Set([
	"worker",
	"supervisor",
	"condition",
	"tool",
	"decision",
]);

export const DECISION_INPUT_MODES = ["image_url", "text", "json"] as const;
export const DECISION_QUESTION_TYPES = [
	"predicate",
	"choice",
	"score",
] as const;
export const DECISION_MAX_QUESTIONS = 400;
export const DECISION_MIN_CHOICES = 2;
export const DECISION_MAX_CHOICES = 255;
export const DECISION_MIN_LEVELS = 2;
export const DECISION_MAX_LEVELS = 10;
export const DECISION_QUESTION_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/;
export const CONDITION_STRING_OPERATORS = ["equals", "contains"] as const;
export const CONDITION_NUMERIC_OPERATORS = ["gt", "gte", "lt", "lte"] as const;
export const CONDITION_OPERATORS = [
	...CONDITION_STRING_OPERATORS,
	...CONDITION_NUMERIC_OPERATORS,
] as const;
export const CONDITION_PATH_SEGMENT_PATTERN = /^[a-zA-Z0-9_ -]+$/;

export type DecisionOption = { value: string; description?: string };
export type DecisionQuestion = {
	name: string;
	type: (typeof DECISION_QUESTION_TYPES)[number];
	instructions: string;
	choices?: DecisionOption[];
	levels?: DecisionOption[];
};

export type WorkflowNodeInput = {
	id?: string;
	nodeKey: string;
	nodeType: string;
	x: number;
	y: number;
	inputKey?: string | null;
	outputKey?: string | null;
	modelId?: string | null;
	toolIds?: string[];
	config?: unknown;
};

export type WorkflowEdgeInput = {
	fromNode: string;
	toNode: string;
};

export function normalizeOptionalStateKey(
	value: string | null | undefined,
	label: string,
): string | null {
	const normalized = value?.trim() ?? "";
	if (!normalized) {
		return null;
	}
	if (normalized.length > 120) {
		throw new Error(`${label} must be 120 characters or fewer.`);
	}
	if (!STATE_KEY_PATTERN.test(normalized)) {
		throw new Error(
			`${label} can include letters, numbers, dots, colons, dashes, and underscores only.`,
		);
	}
	return normalized;
}

export function normalizeOptionalUuid(
	value: string | null | undefined,
): string | null {
	if (!value) return null;
	const normalized = value.trim();
	if (!normalized) return null;
	return normalized;
}

export function isPlainObject(
	value: unknown,
): value is Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return false;
	}

	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

export function normalizePersistedWorkflowNodeConfig(
	config: unknown,
): WorkflowNodeConfig {
	if (typeof config === "string") {
		try {
			const parsed = JSON.parse(config);
			if (!isPlainObject(parsed)) {
				return {};
			}
			const normalized = { ...(parsed as WorkflowNodeConfig) };
			delete normalized.uiPosition;
			return normalized;
		} catch {
			return {};
		}
	}

	if (!isPlainObject(config)) {
		return {};
	}

	const normalized = { ...(config as WorkflowNodeConfig) };
	delete normalized.uiPosition;
	return normalized;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function validateToolMapping(
	mapping: unknown,
	mappingName: "input_mapping" | "output_mapping",
	nodeKey: string,
) {
	if (mapping == null) return;
	if (!isRecord(mapping)) {
		throw new Error(
			`Tool node "${nodeKey}" must provide ${mappingName} as an object when set.`,
		);
	}
	for (const [field, value] of Object.entries(mapping)) {
		if (mappingName === "input_mapping" && typeof value !== "string") {
			continue;
		}
		if (typeof value !== "string") {
			throw new Error(
				`Tool node "${nodeKey}" mapping for "${field}" must be a string.`,
			);
		}
		const normalized = value.trim();
		if (!normalized) {
			throw new Error(
				`Tool node "${nodeKey}" mapping for "${field}" cannot be empty.`,
			);
		}
		if (mappingName === "input_mapping" && normalized.startsWith("_const:")) {
			continue;
		}
		if (!STATE_KEY_PATTERN.test(normalized)) {
			throw new Error(
				`Tool node "${nodeKey}" mapping "${field}" must use letters, numbers, dots, colons, dashes, and underscores only.`,
			);
		}
	}
}

export function normalizeConditionTarget(
	value: unknown,
	nodeKey: string,
	label: "true_target" | "false_target",
): string {
	if (typeof value !== "string") {
		throw new Error(
			`Condition node "${nodeKey}" must set ${label} as a string.`,
		);
	}
	const normalized = value.trim();
	if (!normalized) {
		throw new Error(`Condition node "${nodeKey}" must set ${label}.`);
	}
	if (normalized !== "END" && !NODE_KEY_PATTERN.test(normalized)) {
		throw new Error(
			`Condition node "${nodeKey}" has invalid ${label} "${normalized}".`,
		);
	}
	return normalized;
}

export function appendAdjacency(
	adjacency: Map<string, string[]>,
	fromNode: string,
	toNode: string,
) {
	const next = adjacency.get(fromNode) ?? [];
	if (!next.includes(toNode)) {
		next.push(toNode);
	}
	adjacency.set(fromNode, next);
}

const DECIMAL_NUMBER_PATTERN = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/** Parses a condition value the way the Go runtime does for numeric operators. */
export function parseConditionNumber(value: unknown): number | null {
	if (typeof value !== "string") return null;
	const normalized = value.trim();
	if (!DECIMAL_NUMBER_PATTERN.test(normalized)) return null;
	const number = Number(normalized);
	return Number.isFinite(number) ? number : null;
}

export function isNumericConditionOperator(operator: string) {
	return (CONDITION_NUMERIC_OPERATORS as readonly string[]).includes(operator);
}

/** Returns the trimmed dot path, or null when unset. Mirrors Go parseConditionConfig. */
export function normalizeConditionSourcePath(
	value: unknown,
	nodeKey: string,
): string | null {
	if (value == null) return null;
	if (typeof value !== "string") {
		throw new Error(
			`Condition node "${nodeKey}" source_path must be a string.`,
		);
	}
	const normalized = value.trim();
	if (!normalized) return null;
	for (const segment of normalized.split(".")) {
		if (!CONDITION_PATH_SEGMENT_PATTERN.test(segment)) {
			throw new Error(
				`Condition node "${nodeKey}" source_path "${normalized}" has an invalid segment.`,
			);
		}
	}
	return normalized;
}

function readOptionalString(
	value: unknown,
	nodeKey: string,
	label: string,
): string {
	if (value == null) return "";
	if (typeof value !== "string") {
		throw new Error(`Decision node "${nodeKey}" ${label} must be a string.`);
	}
	return value.trim();
}

function readOptionalArray(
	value: unknown,
	nodeKey: string,
	label: string,
): unknown[] {
	if (value == null) return [];
	if (!Array.isArray(value)) {
		throw new Error(`Decision node "${nodeKey}" ${label} must be a list.`);
	}
	return value;
}

function normalizeDecisionOptions(
	options: unknown[],
	nodeKey: string,
	label: string,
): DecisionOption[] {
	const seen = new Set<string>();
	return options.map((option) => {
		if (!isRecord(option)) {
			throw new Error(`Decision node "${nodeKey}" ${label} must be objects.`);
		}
		const value = readOptionalString(option.value, nodeKey, `${label} value`);
		const description = readOptionalString(
			option.description,
			nodeKey,
			`${label} description`,
		);
		if (!value) {
			throw new Error(
				`Decision node "${nodeKey}" ${label} has an empty value.`,
			);
		}
		if (seen.has(value)) {
			throw new Error(
				`Decision node "${nodeKey}" ${label} has the value "${value}" more than once.`,
			);
		}
		seen.add(value);
		return description ? { value, description } : { value };
	});
}

/** Validates and trims decision questions. Mirrors Go parseDecisionConfig. */
export function normalizeDecisionQuestions(
	value: unknown,
	nodeKey: string,
): DecisionQuestion[] {
	const questions = readOptionalArray(value, nodeKey, "questions");
	if (questions.length === 0 || questions.length > DECISION_MAX_QUESTIONS) {
		throw new Error(
			`Decision node "${nodeKey}" questions must have 1 to ${DECISION_MAX_QUESTIONS} entries.`,
		);
	}
	const names = new Set<string>();
	return questions.map((question, index) => {
		if (!isRecord(question)) {
			throw new Error(
				`Decision node "${nodeKey}" question ${index + 1} must be an object.`,
			);
		}
		const name = readOptionalString(question.name, nodeKey, "question name");
		const type = readOptionalString(question.type, nodeKey, "question type");
		const instructions = readOptionalString(
			question.instructions,
			nodeKey,
			"question instructions",
		);
		if (!DECISION_QUESTION_NAME_PATTERN.test(name)) {
			throw new Error(
				`Decision node "${nodeKey}" question ${index + 1} name must start with a letter and use only letters, digits and underscores (max 64).`,
			);
		}
		if (names.has(name)) {
			throw new Error(
				`Decision node "${nodeKey}" question name "${name}" is used more than once.`,
			);
		}
		names.add(name);
		if (!instructions) {
			throw new Error(
				`Decision node "${nodeKey}" question "${name}" needs instructions.`,
			);
		}
		const choices = readOptionalArray(question.choices, nodeKey, "choices");
		const levels = readOptionalArray(question.levels, nodeKey, "levels");
		switch (type) {
			case "predicate":
				if (choices.length > 0 || levels.length > 0) {
					throw new Error(
						`Decision node "${nodeKey}" predicate question "${name}" cannot have choices or levels.`,
					);
				}
				return { name, type, instructions };
			case "choice":
				if (levels.length > 0) {
					throw new Error(
						`Decision node "${nodeKey}" choice question "${name}" cannot have levels.`,
					);
				}
				if (
					choices.length < DECISION_MIN_CHOICES ||
					choices.length > DECISION_MAX_CHOICES
				) {
					throw new Error(
						`Decision node "${nodeKey}" choice question "${name}" needs ${DECISION_MIN_CHOICES} to ${DECISION_MAX_CHOICES} choices.`,
					);
				}
				return {
					name,
					type,
					instructions,
					choices: normalizeDecisionOptions(
						choices,
						nodeKey,
						`choice question "${name}"`,
					),
				};
			case "score":
				if (choices.length > 0) {
					throw new Error(
						`Decision node "${nodeKey}" score question "${name}" cannot have choices.`,
					);
				}
				if (
					levels.length < DECISION_MIN_LEVELS ||
					levels.length > DECISION_MAX_LEVELS
				) {
					throw new Error(
						`Decision node "${nodeKey}" score question "${name}" needs ${DECISION_MIN_LEVELS} to ${DECISION_MAX_LEVELS} levels.`,
					);
				}
				return {
					name,
					type,
					instructions,
					levels: normalizeDecisionOptions(
						levels,
						nodeKey,
						`score question "${name}"`,
					),
				};
			default:
				throw new Error(
					`Decision node "${nodeKey}" question "${name}" type must be predicate, choice or score.`,
				);
		}
	});
}
