import type { ChatScope } from "@arcnem-vision/shared";
import type { BaseMessageLike } from "@langchain/core/messages";
import { EventType, type StreamChunk } from "@tanstack/ai";
import { ChatModelError, describeChatModelError } from "../chat-model";
import { assertModelResponseComplete } from "../chat-model-response";
import { describeErrorForLog } from "../unexpected-error";
import {
	createCitationSink,
	type DocumentChat,
	getDocumentChat,
} from "./agent";
import {
	chunkAssistantText,
	dedupeCitations,
	extractLastAssistantText,
} from "./helpers";

type DocumentChatStreamOptions = {
	messages: BaseMessageLike[];
	conversationId: string;
	organizationId: string;
	userId: string;
	scope: ChatScope;
	/** Defaults to the chat that DOCUMENT_CHAT_MODEL selects. */
	chat?: DocumentChat;
};

const HEARTBEAT_INTERVAL_MS = 5_000;

// Only the model's errors are written for people. The rest goes to the log.
function chatErrorMessage(error: unknown) {
	if (error instanceof ChatModelError) return error.message;
	console.error("Document chat failed", describeErrorForLog(error));
	return "Document chat failed. Please try again.";
}

export function createDocumentChatResponse(options: DocumentChatStreamOptions) {
	const encoder = new TextEncoder();
	let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
	let closed = false;
	const stopHeartbeat = () => {
		if (heartbeatTimer) {
			clearInterval(heartbeatTimer);
			heartbeatTimer = null;
		}
	};
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			heartbeatTimer = setInterval(() => {
				if (!closed) {
					controller.enqueue(encoder.encode(": ping\n\n"));
				}
			}, HEARTBEAT_INTERVAL_MS);

			const writeChunk = (chunk: StreamChunk) => {
				if (!closed) {
					controller.enqueue(
						encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`),
					);
				}
			};

			void (async () => {
				try {
					for await (const chunk of streamDocumentChatResponse(options)) {
						writeChunk(chunk);
					}
				} catch (error) {
					writeChunk({
						type: EventType.RUN_ERROR,
						runId: options.conversationId,
						message: chatErrorMessage(error),
						timestamp: Date.now(),
					});
				} finally {
					closed = true;
					stopHeartbeat();
					try {
						controller.enqueue(encoder.encode("data: [DONE]\n\n"));
					} catch {
						// stream already cancelled
					}
					try {
						controller.close();
					} catch {
						// stream already closed
					}
				}
			})();
		},
		cancel() {
			closed = true;
			stopHeartbeat();
		},
	});

	return new Response(stream, {
		headers: {
			"Cache-Control": "no-cache",
			Connection: "keep-alive",
			"Content-Type": "text/event-stream",
		},
	});
}

async function* streamDocumentChatResponse(
	options: DocumentChatStreamOptions,
): AsyncGenerator<StreamChunk> {
	const runId = options.conversationId;
	const messageId = `assistant-${crypto.randomUUID()}`;
	const timestamp = () => Date.now();

	yield {
		type: EventType.RUN_STARTED,
		runId,
		threadId: options.conversationId,
		timestamp: timestamp(),
	};

	let chat = options.chat;
	try {
		chat ??= getDocumentChat();
		const citationSink = createCitationSink();
		const result = await chat.agent.invoke(
			{ messages: options.messages },
			{
				context: {
					organizationId: options.organizationId,
					userId: options.userId,
					scope: options.scope,
					citationSink,
				},
				configurable: {
					thread_id: options.conversationId,
					run_id: runId,
				},
			},
		);

		assertModelResponseComplete(result.messages.at(-1), chat.provider);
		const answer =
			extractLastAssistantText(result.messages) ||
			"I couldn't find enough grounded information in the current document collection to answer that confidently yet.";
		const citations = dedupeCitations(citationSink.citations).slice(0, 8);

		yield {
			type: EventType.TEXT_MESSAGE_START,
			messageId,
			role: "assistant",
			timestamp: timestamp(),
		};

		for (const chunk of chunkAssistantText(answer)) {
			yield {
				type: EventType.TEXT_MESSAGE_CONTENT,
				messageId,
				delta: chunk,
				timestamp: timestamp(),
			};
		}

		if (citations.length > 0) {
			yield {
				type: EventType.CUSTOM,
				name: "assistant_sources",
				value: {
					messageId,
					citations,
				},
				timestamp: timestamp(),
			};
		}

		yield {
			type: EventType.TEXT_MESSAGE_END,
			messageId,
			timestamp: timestamp(),
		};
		yield {
			type: EventType.RUN_FINISHED,
			threadId: options.conversationId,
			runId,
			finishReason: "stop",
			timestamp: timestamp(),
		};
	} catch (cause) {
		const error = chat ? describeChatModelError(cause, chat.provider) : cause;
		yield {
			type: EventType.RUN_ERROR,
			runId,
			message: chatErrorMessage(error),
			timestamp: timestamp(),
		};
	}
}
