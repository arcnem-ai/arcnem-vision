import { nodeLabel } from "./labels";

// What the agents store with a failed run. models/shared/providers decides which
// answer of which provider has which reason; the words for it are only here.
export type StoredFailure = {
	reason: string | null;
	provider: string | null;
	keySetting: string | null;
};

const PROVIDER_NAMES: Record<string, string> = {
	OPENAI: "OpenAI",
	ANTHROPIC: "Anthropic",
	GOOGLE: "Google",
	TYPESAFE: "TypeSafe AI",
	OPENROUTER: "OpenRouter",
	REPLICATE: "Replicate",
};

type Words = {
	cause: string;
	advice: string | null;
	refusesKey: boolean;
	// Only a run shows whether the new key or the new credit works.
	tryOneFirst: boolean;
};

const NEW_KEY =
	"Set a key that works, restart the service that uses it, and run the failed runs again.";

function describeStored(failure: StoredFailure): Words | null {
	const { provider: id, keySetting: key } = failure;
	if (!id || !key) return null;
	const provider = PROVIDER_NAMES[id] ?? id;
	const refusesKey = failure.reason === "key_refused";
	const tryOneFirst = refusesKey || failure.reason === "no_credit";
	switch (failure.reason) {
		case "key_refused":
			return {
				cause: `${provider} refused the key in ${key}`,
				advice: NEW_KEY,
				refusesKey,
				tryOneFirst,
			};
		case "no_credit":
			return {
				cause: `The ${provider} account of ${key} has no credit left or reached its limit`,
				advice: `Add credit or raise the limit at ${provider}, and run the failed runs again.`,
				refusesKey,
				tryOneFirst,
			};
		case "model_missing":
			return {
				cause: `${provider} does not offer the model`,
				advice:
					id === "OPENROUTER"
						? `Choose another model in the workflow, or check that the key in ${key} may use this one and that OPENROUTER_DATA_POLICY leaves a host for it.`
						: `Choose another model in the workflow, or check that the key in ${key} may use this one.`,
				refusesKey,
				tryOneFirst,
			};
		case "provider_down":
			return {
				cause: `${provider} did not answer`,
				advice: `Wait until ${provider} works again, and run the failed runs again. The key in ${key} is not the cause.`,
				refusesKey,
				tryOneFirst,
			};
		default:
			return null;
	}
}

// The agents' messages, from the most to the least exact. The full message stays
// in the run's details.
const KEY_REFUSED = "The model provider refused the key";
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
	// Not 403: it can also be about a region, a host or the content.
	[/status=401\b/, KEY_REFUSED],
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

// A run from before the agents stored the reason has only its text.
function describeText(message: string): Words {
	const cause =
		CAUSES.find(([pattern]) => pattern.test(message))?.[1] ??
		"Something went wrong";
	const refusesKey = cause === KEY_REFUSED;
	return {
		cause,
		advice: refusesKey ? NEW_KEY : null,
		refusesKey,
		tryOneFirst: refusesKey,
	};
}

export function describeFailure(
	error: string | null,
	stoppedNodeKey: string | null,
	stored?: StoredFailure,
) {
	const message = error ?? "";
	const nodeKey = stoppedNodeKey ?? nodeInMessage(message);
	const words = (stored && describeStored(stored)) ?? describeText(message);
	const { cause } = words;
	return {
		...words,
		nodeKey,
		reason: nodeKey ? `${cause} at the ${nodeLabel(nodeKey)} step` : cause,
	};
}
