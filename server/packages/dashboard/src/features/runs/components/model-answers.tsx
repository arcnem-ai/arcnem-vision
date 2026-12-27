import { Table, TableCell, TableHead } from "@/components/ui/table";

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
		<div className="space-y-1.5">
			<Table>
				<thead>
					<tr>
						<TableHead>Model</TableHead>
						<TableHead>Host</TableHead>
						<TableHead>Tokens</TableHead>
						<TableHead>Cost</TableHead>
					</tr>
				</thead>
				<tbody>
					{summary.rows.map((row) => (
						<tr key={row.key}>
							<TableCell>{row.model}</TableCell>
							<TableCell>{row.host}</TableCell>
							<TableCell>{row.tokens}</TableCell>
							<TableCell>{row.cost}</TableCell>
						</tr>
					))}
				</tbody>
			</Table>
			{summary.totalCost && summary.rows.length > 1 ? (
				<p className="text-sm text-muted-foreground tabular-nums">
					{summary.totalCost} for {summary.rows.length} calls
				</p>
			) : null}
		</div>
	);
}
