const MODEL_RECORD_PREFIX = "__model:";

type ModelAnswerRow = {
	key: string;
	model: string;
	host: string;
	tokens: string;
	cost: string;
};

export type ModelAnswersSummary = {
	rows: ModelAnswerRow[];
	totalCost: string | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readText(value: unknown) {
	return typeof value === "string" && value ? value : "—";
}

function readCount(value: unknown) {
	return typeof value === "number" ? String(value) : "—";
}

// A call can cost far less than a cent, so small costs keep their digits.
function formatCost(value: unknown) {
	if (typeof value !== "number" || !Number.isFinite(value)) return null;
	return `$${value.toLocaleString("en-US", { maximumSignificantDigits: 4, useGrouping: false })}`;
}

/**
 * Reads which model and host answered a node's calls, from the
 * `__model:<node_key>` entry of a step's state delta. Direct providers add none.
 */
export function extractModelAnswers(
	stateDelta: unknown,
	nodeKey: string,
): ModelAnswersSummary | null {
	if (!isRecord(stateDelta)) return null;
	const record = stateDelta[`${MODEL_RECORD_PREFIX}${nodeKey}`];
	if (!isRecord(record) || !Array.isArray(record.calls)) return null;
	const calls = record.calls.filter(isRecord);
	if (calls.length === 0) return null;
	return {
		rows: calls.map((call, index) => ({
			key: String(index),
			model: readText(call.model),
			host: readText(call.host),
			tokens: `${readCount(call.input_tokens)} in · ${readCount(call.output_tokens)} out`,
			cost: formatCost(call.cost_usd) ?? "—",
		})),
		totalCost: formatCost(record.cost_usd),
	};
}

export function ModelAnswers({ summary }: { summary: ModelAnswersSummary }) {
	return (
		<div className="mb-2 space-y-1">
			<div className="overflow-x-auto rounded-md border border-slate-200">
				<table className="w-full text-left text-xs text-slate-700">
					<thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
						<tr>
							<th className="px-2 py-1 font-medium">Model</th>
							<th className="px-2 py-1 font-medium">Host</th>
							<th className="px-2 py-1 font-medium">Tokens</th>
							<th className="px-2 py-1 font-medium">Cost</th>
						</tr>
					</thead>
					<tbody>
						{summary.rows.map((row) => (
							<tr key={row.key} className="border-t border-slate-100">
								<td className="px-2 py-1 font-mono">{row.model}</td>
								<td className="px-2 py-1">{row.host}</td>
								<td className="px-2 py-1 tabular-nums">{row.tokens}</td>
								<td className="px-2 py-1 tabular-nums">{row.cost}</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
			{summary.totalCost && summary.rows.length > 1 ? (
				<p className="text-[11px] text-slate-400">
					{summary.totalCost} for {summary.rows.length} calls
				</p>
			) : null}
		</div>
	);
}
