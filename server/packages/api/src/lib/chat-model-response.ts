import { type ChatModelProvider, chatModelProviderLabel } from "./chat-model";

// The model refused the request, as opposed to failing to answer it.
export class ModelRefusalError extends Error {
	constructor(provider: ChatModelProvider) {
		super(`${chatModelProviderLabel(provider)} declined this request.`);
		this.name = "ModelRefusalError";
	}
}

type Metadata = Record<string, unknown> | undefined;
type Outcome = "complete" | "refused" | "incomplete";

// LangChain exposes each provider's own completion fields in response_metadata.
const OUTCOMES: Record<ChatModelProvider, (metadata: Metadata) => Outcome> = {
	OPENAI: (metadata) => {
		if (metadata?.error || metadata?.status !== "completed")
			return "incomplete";
		const output = metadata.output;
		const refused =
			Array.isArray(output) &&
			output.some(
				(item) =>
					Array.isArray(item?.content) &&
					item.content.some(
						(part: { type?: string }) => part.type === "refusal",
					),
			);
		return refused ? "refused" : "complete";
	},
	ANTHROPIC: (metadata) => {
		switch (metadata?.stop_reason) {
			case "end_turn":
			case "stop_sequence":
				return "complete";
			case "refusal":
				return "refused";
			default:
				return "incomplete";
		}
	},
};

export function assertModelResponseComplete(
	message: { response_metadata?: Record<string, unknown> } | undefined,
	provider: ChatModelProvider,
) {
	const outcome = OUTCOMES[provider](message?.response_metadata);
	if (outcome === "refused") throw new ModelRefusalError(provider);
	if (outcome === "incomplete") {
		throw new Error(
			`${chatModelProviderLabel(provider)} did not complete the response. Please retry.`,
		);
	}
}
