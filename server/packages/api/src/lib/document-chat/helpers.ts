import type {
	DocumentChatCitation,
	DocumentChatMessage,
	DocumentChatRequest,
} from "@arcnem-vision/shared";
import type { BaseMessageLike } from "@langchain/core/messages";
import { AIMessage, HumanMessage, ToolMessage } from "langchain";

function contentToPlainText(content: unknown): string {
	if (typeof content === "string") {
		return content;
	}
	if (!Array.isArray(content)) {
		return "";
	}

	return content
		.map((part) => {
			if (typeof part === "string") {
				return part;
			}
			if (!part || typeof part !== "object") {
				return "";
			}
			if ("text" in part && typeof part.text === "string") {
				return part.text;
			}
			if ("content" in part && typeof part.content === "string") {
				return part.content;
			}
			return "";
		})
		.filter(Boolean)
		.join("\n");
}

function getMessageContent(message: DocumentChatMessage) {
	if ("parts" in message && Array.isArray(message.parts)) {
		return message.parts;
	}

	return message.content;
}

export function toAgentMessages(
	messages: DocumentChatRequest["messages"],
): BaseMessageLike[] {
	return messages.flatMap((message): BaseMessageLike[] => {
		const content = contentToPlainText(getMessageContent(message));
		switch (message.role) {
			case "assistant": {
				const toolCalls =
					"toolCalls" in message ? (message.toolCalls as never) : undefined;
				// A failed answer leaves an empty turn in the dashboard's history,
				// and Claude rejects a conversation that contains one.
				if (!content.trim() && !toolCalls) return [];
				return [
					new AIMessage({
						content,
						name:
							"name" in message && typeof message.name === "string"
								? message.name
								: undefined,
						tool_calls: toolCalls,
					}),
				];
			}
			case "tool":
				return [
					new ToolMessage({
						content,
						tool_call_id:
							"toolCallId" in message
								? (message.toolCallId ?? crypto.randomUUID())
								: crypto.randomUUID(),
					}),
				];
			case "system":
				return [new HumanMessage(content)];
			default:
				return [new HumanMessage(content)];
		}
	});
}

export function extractLastAssistantText(messages: unknown): string {
	if (!Array.isArray(messages)) {
		return "";
	}

	for (let index = messages.length - 1; index >= 0; index -= 1) {
		const message = messages[index] as {
			role?: string;
			type?: string;
			content?: unknown;
			parts?: unknown;
			_getType?: () => string;
		};
		const messageType = message?._getType?.() ?? message?.type ?? message?.role;
		if (messageType !== "ai" && messageType !== "assistant") {
			continue;
		}

		return contentToPlainText(message.parts ?? message.content);
	}

	return "";
}

/** Cuts an answer after a word, so the pieces together are the whole answer. */
export function chunkAssistantText(text: string): string[] {
	const chunks: string[] = [];
	let currentChunk = "";

	// Each word keeps the space after it, which can be a line break or an indent.
	for (const word of text.trim().match(/\S+\s*/g) ?? []) {
		if (currentChunk && (currentChunk + word).trimEnd().length > 80) {
			chunks.push(currentChunk);
			currentChunk = "";
		}
		currentChunk += word;
	}

	if (currentChunk) {
		chunks.push(currentChunk);
	}

	return chunks;
}

export function dedupeCitations(
	citations: DocumentChatCitation[],
): DocumentChatCitation[] {
	const deduped = new Map<string, DocumentChatCitation>();

	for (const citation of citations) {
		if (!deduped.has(citation.documentId)) {
			deduped.set(citation.documentId, citation);
			continue;
		}

		const current = deduped.get(citation.documentId);
		if (!current) {
			continue;
		}

		if (
			citation.excerpt.length > current.excerpt.length &&
			citation.excerpt.length <= 280
		) {
			deduped.set(citation.documentId, citation);
		}
	}

	return Array.from(deduped.values());
}
