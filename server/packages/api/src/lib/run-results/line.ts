import type { ResultConfidence } from "@arcnem-vision/shared";
import { humanize, memberLabel, nodeLabel, shorten } from "./labels";
import {
	CONDITION_NEXT_PREFIX,
	REVIEW_VERDICTS,
	type ReviewCause,
	VERDICT_FIELDS,
} from "./review-rule";

export type ResultNode = {
	nodeKey: string;
	nodeType: string;
	inputKey: string | null;
	outputKey: string | null;
	config: unknown;
	toolNames: string[];
};

type JSONObject = Record<string, unknown>;

export type Answer = {
	answer: string;
	question: string;
	confidence: ResultConfidence | null;
	// Why, in the words of the model.
	explanation: string | null;
};

// An answer and the node that gave it.
export type FoundAnswer = Answer & { nodeKey: string };

const isObject = (value: unknown): value is JSONObject =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string =>
	typeof value === "string" && value.trim() !== "";

const textOrNull = (value: unknown) => (isText(value) ? value.trim() : null);

export const configOf = (node: ResultNode) =>
	isObject(node.config) ? node.config : {};

const percent = (confidence: number) => `${Math.round(confidence * 100)}%`;

// Keep it the same as the sureness in review-rule.ts.
function sureness(answer: JSONObject): number | null {
	const number = (value: unknown) => (typeof value === "number" ? value : null);
	if (answer.type === "predicate") {
		const probability = number(answer.probability);
		return probability === null ? null : Math.max(probability, 1 - probability);
	}
	const confidence = number(answer.confidence);
	if (answer.type !== "choice" || confidence !== null) return confidence;
	return isObject(answer.probabilities)
		? number(answer.probabilities[String(answer.choice)])
		: null;
}

function decisionAnswer(name: string, value: unknown): Answer | null {
	if (!isObject(value)) return null;
	let answer: string;
	if (value.type === "predicate" && typeof value.probability === "number") {
		answer = value.probability >= 0.5 ? "Yes" : "No";
	} else if (value.type === "choice" && isText(value.choice)) {
		answer = humanize(value.choice);
	} else if (value.type === "score" && typeof value.score === "number") {
		answer = String(Math.round(value.score * 100) / 100);
	} else {
		return null;
	}
	return {
		answer,
		question: humanize(name),
		confidence: sureness(value),
		explanation: textOrNull(value.reason),
	};
}

// A decision node can ask many questions. The first one is the line's answer.
function firstDecisionAnswer(node: ResultNode, output: unknown): Answer | null {
	if (!isObject(output)) return null;
	const { questions } = configOf(node);
	const names = Array.isArray(questions)
		? questions.map((question) => String(isObject(question) && question.name))
		: [];
	for (const name of [...names, ...Object.keys(output)]) {
		const answer = decisionAnswer(name, output[name]);
		if (answer) return answer;
	}
	return null;
}

function structuredOutput(value: unknown): JSONObject | null {
	if (isObject(value)) return value;
	if (!isText(value) || !value.trimStart().startsWith("{")) return null;
	try {
		const parsed: unknown = JSON.parse(value);
		return isObject(parsed) ? parsed : null;
	} catch {
		return null;
	}
}

const asksForReview = (value: unknown) =>
	(REVIEW_VERDICTS as readonly unknown[]).includes(value);

function structuredAnswer(output: JSONObject): Answer | null {
	const level = output.confidence;
	const confidence =
		level === "low" || level === "medium" || level === "high" ? level : null;
	const explanation = textOrNull(output.observation_text);
	const verdict = VERDICT_FIELDS.find((field) => asksForReview(output[field]));
	if (verdict) {
		return {
			answer: humanize(String(output[verdict])),
			question: humanize(verdict.replace("_type", "")),
			confidence,
			explanation,
		};
	}
	if (isText(output.finding_type)) {
		return {
			answer: humanize(output.finding_type),
			question: "Finding",
			confidence,
			explanation,
		};
	}
	const list = Object.entries(output).find(([, value]) => Array.isArray(value));
	if (list) {
		return {
			answer: String((list[1] as unknown[]).length),
			question: humanize(list[0]),
			confidence,
			explanation,
		};
	}
	for (const [key, value] of Object.entries(output)) {
		if (key === "confidence") continue;
		if (typeof value === "boolean") {
			return {
				answer: value ? "Yes" : "No",
				question: humanize(key),
				confidence,
				explanation,
			};
		}
		if (typeof value === "number" || isText(value)) {
			return {
				answer: shorten(String(value)),
				question: humanize(key),
				confidence,
				explanation,
			};
		}
	}
	return null;
}

// The most exact answer that the run has: a decision, then a worker's structured
// output, a named condition, the member a supervisor chose, and last its text.
// Among equals the node that ran last wins. ranNodeKeys is in the order of the run.
export function findAnswer(
	nodes: ResultNode[],
	outputs: JSONObject,
	ranNodeKeys: string[],
): FoundAnswer | null {
	const lastRun = (node: ResultNode) => ranNodeKeys.lastIndexOf(node.nodeKey);
	const latestFirst = [...nodes].sort((a, b) => lastRun(b) - lastRun(a));
	const outputOf = (node: ResultNode) =>
		node.outputKey ? outputs[node.outputKey] : undefined;
	const first = (
		types: string[],
		read: (node: ResultNode) => Answer | null,
	) => {
		for (const node of latestFirst) {
			const answer = types.includes(node.nodeType) ? read(node) : null;
			if (answer) return { ...answer, nodeKey: node.nodeKey };
		}
		return null;
	};
	const writers = ["worker", "supervisor"];

	return (
		first(["decision"], (node) => firstDecisionAnswer(node, outputOf(node))) ??
		first(writers, (node) => {
			const output = structuredOutput(outputOf(node));
			return output && structuredAnswer(output);
		}) ??
		first(["condition"], (node) => {
			const matched = outputOf(node);
			return typeof matched === "boolean" && node.outputKey
				? {
						answer: matched ? "Yes" : "No",
						question: humanize(node.outputKey),
						confidence: null,
						explanation: null,
					}
				: null;
		}) ??
		first(["supervisor"], (node) => {
			const { members } = configOf(node);
			if (!Array.isArray(members)) return null;
			const chosen = [...ranNodeKeys]
				.reverse()
				.find((key) => members.includes(key));
			return chosen
				? {
						answer: memberLabel(chosen, members.map(String)),
						question: "Route",
						confidence: null,
						explanation: null,
					}
				: null;
		}) ??
		first(writers, (node) => {
			const text = outputOf(node);
			return isText(text) && node.outputKey
				? {
						answer: shorten(text),
						question: humanize(node.outputKey),
						confidence: null,
						explanation: null,
					}
				: null;
		})
	);
}

// The answer that caused the review and the reason in one sentence.
export function describeReview(
	review: ReviewCause,
	nodes: ResultNode[],
	outputs: JSONObject,
	ranNodeKeys: string[],
): { answer: FoundAnswer | null; reason: string } {
	const usual = findAnswer(nodes, outputs, ranNodeKeys);
	const from = (answer: Answer | null, outputKey: string) => {
		const writer = nodes.find((node) => node.outputKey === outputKey);
		return answer && { ...answer, nodeKey: writer?.nodeKey ?? "" };
	};

	if (review.cause === "gate") {
		const nodeKey = review.key.slice(CONDITION_NEXT_PREFIX.length);
		const gate = nodes.find((node) => node.nodeKey === nodeKey);
		const config = gate ? configOf(gate) : {};
		const source = outputs[String(config.source_key)];
		const question = String(config.source_path ?? "").split(".")[0] ?? "";
		const read = isObject(source)
			? decisionAnswer(question, source[question])
			: null;
		const stopped = `the run stopped at the ${nodeLabel(nodeKey)} step`;
		return {
			answer: from(read, String(config.source_key)) ?? usual,
			reason:
				read && typeof read.confidence === "number"
					? `${read.question}? ${read.answer}, ${percent(read.confidence)} sure, so ${stopped}`
					: `T${stopped.slice(1)}`,
		};
	}

	if (review.cause === "uncertain") {
		const source = outputs[review.key];
		const question = review.question ?? "";
		const read = isObject(source)
			? decisionAnswer(question, source[question])
			: null;
		return {
			answer: from(read, review.key) ?? usual,
			reason:
				read && typeof read.confidence === "number"
					? `${read.question}? Not sure, ${percent(read.confidence)}`
					: "The answer is not sure",
		};
	}

	const output = structuredOutput(outputs[review.key]);
	const said = [
		output?.manual_review_reason,
		output?.retake_reason,
		output?.retake_recommendation,
	].find(isText);
	const wantsPicture = VERDICT_FIELDS.some(
		(field) => output?.[field] === "needs_better_image",
	);
	return {
		answer: output ? from(structuredAnswer(output), review.key) : usual,
		reason:
			said?.trim() ??
			(wantsPicture
				? "The workflow asks for a better picture"
				: "The workflow asks a person to check this picture"),
	};
}
