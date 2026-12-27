import { nodeLabel } from "./labels";

// The agents' messages, from the most to the least exact. The full message stays
// in the run's details.
const CAUSES: ReadonlyArray<[RegExp, string]> = [
	[/reached its time limit/, "The run took too long and was stopped"],
	[/reached its limit of \d+ steps/, "The workflow went in circles"],
	[/did not finish within \d+ hours/, "The run never finished"],
	[
		/agents stopped before the run finished/,
		"The service stopped before the run finished",
	],
	[/checkpoint limit/, "The result was too large to save"],
	[/panicked/, "An unexpected error stopped the run"],
	[/node .+ timed out after/, "The work took too long"],
	[/failed to download|error downloading/, "A picture could not be loaded"],
	[/hit max iterations/, "The model used all its tries without an answer"],
	[/status=40[13]\b/, "The model provider refused the key"],
	[/status=429\b/, "The model provider accepts no more requests for now"],
	[
		/status=(timeout|408|504)\b|timed out|did not finish within|did not start the prediction in time/,
		"The model provider did not answer in time",
	],
	[
		/status=(5\d\d|transport_error)\b|provider unavailable|replicate request failed/,
		"The model provider did not answer",
	],
	[
		/status=unsupported_input|input cannot be sent/,
		"The model cannot take this input",
	],
	[/was refused by the provider|status=refused/, "The model refused to answer"],
	[
		/invalid structured output|response could not be read|did not return a route|routed to unknown member|replicate answered|^.*decision (question|answer)/,
		"The model gave an answer that could not be used",
	],
	[/replicate prediction/, "The model could not process the picture"],
	[/status=4\d\d\b/, "The model provider rejected the request"],
	[/provider request failed/, "The model provider reported an error"],
	[
		/state is missing|source_path|is not numeric/,
		"A value from an earlier step was missing",
	],
	[
		/requires a|must have|must be|invalid config|cannot decide|was not found in graph|failed to build/,
		"The workflow is not set up correctly",
	],
];

// The agents write `node "a key"`, and the graph library `in node a_key:`.
function nodeInMessage(error: string) {
	const match = /\bnode (?:"([^"]+)"|([^\s":,]+))/.exec(error);
	return match?.[1] ?? match?.[2] ?? null;
}

export function describeFailure(
	error: string | null,
	stoppedNodeKey: string | null,
) {
	const message = error ?? "";
	const nodeKey = stoppedNodeKey ?? nodeInMessage(message);
	const cause =
		CAUSES.find(([pattern]) => pattern.test(message))?.[1] ??
		"Something went wrong";
	return {
		nodeKey,
		reason: nodeKey ? `${cause} at the ${nodeLabel(nodeKey)} step` : cause,
	};
}
