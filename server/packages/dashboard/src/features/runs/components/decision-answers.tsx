const DECISION_PROVENANCE_PREFIX = "__decision:";

type DecisionAnswerRow = {
	name: string;
	type: string;
	answer: string;
	confidence: string;
};

export type DecisionSummary = {
	rows: DecisionAnswerRow[];
	inputTokens: number | null;
	latencyMs: number | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function formatNumber(value: unknown, digits = 2) {
	return typeof value === "number" && Number.isFinite(value)
		? value.toFixed(digits)
		: "—";
}

function readNumber(value: unknown) {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function describeAnswer(type: string, answer: Record<string, unknown>) {
	switch (type) {
		case "predicate":
			return {
				answer: formatNumber(answer.probability),
				confidence: formatNumber(answer.probability),
			};
		case "choice":
			return {
				answer: typeof answer.choice === "string" ? answer.choice : "—",
				confidence: formatNumber(answer.confidence),
			};
		case "score":
			return {
				answer: formatNumber(answer.score),
				confidence: formatNumber(answer.confidence),
			};
		default:
			return { answer: "—", confidence: "—" };
	}
}

/**
 * Reads a decision node's answers from a step's state delta. The provenance
 * entry (`__decision:<node_key>`) lists the questions; the answers live in the
 * other delta key whose object holds those question names.
 */
export function extractDecisionSummary(
	stateDelta: unknown,
): DecisionSummary | null {
	if (!isRecord(stateDelta)) return null;
	const provenanceKey = Object.keys(stateDelta).find((key) =>
		key.startsWith(DECISION_PROVENANCE_PREFIX),
	);
	if (!provenanceKey) return null;
	const provenance = stateDelta[provenanceKey];
	if (!isRecord(provenance) || !Array.isArray(provenance.questions)) {
		return null;
	}
	const questions = provenance.questions.flatMap((question) =>
		isRecord(question) && typeof question.name === "string"
			? [
					{
						name: question.name,
						type: typeof question.type === "string" ? question.type : "",
					},
				]
			: [],
	);
	if (questions.length === 0) return null;

	const answers = Object.entries(stateDelta).find(
		([key, value]) =>
			key !== provenanceKey &&
			!key.startsWith(DECISION_PROVENANCE_PREFIX) &&
			isRecord(value) &&
			questions.every((question) => question.name in value),
	)?.[1] as Record<string, unknown> | undefined;
	if (!answers) return null;

	const usage = isRecord(provenance.usage) ? provenance.usage : {};
	return {
		rows: questions.map((question) => {
			const answer = isRecord(answers[question.name])
				? (answers[question.name] as Record<string, unknown>)
				: {};
			const type =
				typeof answer.type === "string" ? answer.type : question.type;
			return { name: question.name, type, ...describeAnswer(type, answer) };
		}),
		inputTokens: readNumber(usage.input_tokens),
		latencyMs: readNumber(provenance.latency_ms),
	};
}

export function DecisionAnswers({ summary }: { summary: DecisionSummary }) {
	return (
		<div className="mb-2 space-y-1">
			<div className="overflow-x-auto rounded-md border border-slate-200">
				<table className="w-full text-left text-xs text-slate-700">
					<thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
						<tr>
							<th className="px-2 py-1 font-medium">Question</th>
							<th className="px-2 py-1 font-medium">Type</th>
							<th className="px-2 py-1 font-medium">Answer</th>
							<th className="px-2 py-1 font-medium">
								Probability / confidence
							</th>
						</tr>
					</thead>
					<tbody>
						{summary.rows.map((row) => (
							<tr key={row.name} className="border-t border-slate-100">
								<td className="px-2 py-1 font-mono">{row.name}</td>
								<td className="px-2 py-1">{row.type}</td>
								<td className="px-2 py-1 tabular-nums">{row.answer}</td>
								<td className="px-2 py-1 tabular-nums">{row.confidence}</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
			<p className="text-[11px] text-slate-400">
				{summary.inputTokens ?? "—"} input tokens ·{" "}
				{summary.latencyMs === null ? "—" : `${summary.latencyMs}ms`}
			</p>
		</div>
	);
}
