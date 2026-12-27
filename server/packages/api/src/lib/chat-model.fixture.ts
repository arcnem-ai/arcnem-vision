import type { ChatModelProvider } from "./chat-model";

// Fake provider servers for tests. The Claude one also enforces the request
// rules of the current Claude models that differ from OpenAI's.

type Reply =
	| { text: string }
	| { tool: string; input: Record<string, unknown> }
	| { refusal: true }
	| { truncated: string }
	| {
			status: number;
			message: string;
			metadata?: Record<string, unknown>;
			/** Google's name of the error. */
			code?: string;
	  }
	/** Sent as it is. */
	| { status: number; body: unknown }
	/** Sent as it is, with status 200. */
	| { raw: Record<string, unknown> };

type AnswerReply = Exclude<
	Reply,
	{ status: number } | { raw: Record<string, unknown> }
>;

type RecordedRequest = {
	path: string;
	// biome-ignore lint/suspicious/noExplicitAny: provider request bodies are asserted field by field
	body: any;
	authorized: boolean;
};

export const FAKE_KEY = "fake-key-5f2c";

function openAIReply(reply: AnswerReply, id: number) {
	const message = (content: unknown) => ({
		type: "message",
		id: `msg_${id}`,
		role: "assistant",
		status: "completed",
		content: [content],
	});
	const text = (value: string) =>
		message({ type: "output_text", text: value, annotations: [] });
	const output =
		"text" in reply
			? text(reply.text)
			: "truncated" in reply
				? text(reply.truncated)
				: "refusal" in reply
					? message({ type: "refusal", refusal: "I can't help with that." })
					: {
							type: "function_call",
							id: `fc_${id}`,
							call_id: `call_${id}`,
							name: reply.tool,
							arguments: JSON.stringify(reply.input),
							status: "completed",
						};
	return {
		id: `resp_${id}`,
		object: "response",
		created_at: 0,
		model: "fake",
		status: "truncated" in reply ? "incomplete" : "completed",
		...("truncated" in reply
			? { incomplete_details: { reason: "max_output_tokens" } }
			: {}),
		output: [output],
		usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
	};
}

function claudeReply(reply: AnswerReply, id: number) {
	const thinking = { type: "thinking", thinking: "", signature: `sig_${id}` };
	const [content, stop_reason] =
		"text" in reply
			? [[thinking, { type: "text", text: reply.text }], "end_turn"]
			: "truncated" in reply
				? [[thinking, { type: "text", text: reply.truncated }], "max_tokens"]
				: "refusal" in reply
					? [[], "refusal"]
					: [
							[
								thinking,
								{
									type: "tool_use",
									id: `toolu_${id}`,
									name: reply.tool,
									input: reply.input,
								},
							],
							"tool_use",
						];
	return {
		id: `msg_${id}`,
		type: "message",
		role: "assistant",
		model: "fake",
		content,
		stop_reason,
		stop_sequence: null,
		usage: { input_tokens: 10, output_tokens: 5 },
	};
}

function geminiReply(reply: AnswerReply, id: number) {
	const said = (text: string) => ({
		type: "model_output",
		content: [{ type: "text", text }],
	});
	const [status, step] =
		"text" in reply
			? ["completed", said(reply.text)]
			: "truncated" in reply
				? ["incomplete", said(reply.truncated)]
				: "refusal" in reply
					? ["failed", null]
					: [
							"requires_action",
							{
								type: "function_call",
								id: `call_${id}`,
								name: reply.tool,
								arguments: reply.input,
							},
						];
	return {
		id: `v1_${id}`,
		object: "interaction",
		model: "fake",
		status,
		steps: step ? [{ type: "thought", signature: `sig_${id}` }, step] : [],
		...(step ? {} : { errors: [{ code: "safety", message: "private" }] }),
		usage: {
			total_input_tokens: 10,
			total_output_tokens: 3,
			total_thought_tokens: 2,
			total_tokens: 15,
		},
	};
}

const REJECTED_SCHEMA_KEYS = [
	"minimum",
	"maximum",
	"exclusiveMinimum",
	"exclusiveMaximum",
	"multipleOf",
	"maxItems",
];

function findRejectedSchemaKey(value: unknown): string | undefined {
	if (!value || typeof value !== "object") return undefined;
	for (const [key, child] of Object.entries(value)) {
		if (REJECTED_SCHEMA_KEYS.includes(key) && typeof child === "number")
			return key;
		if (key === "additionalProperties" && child !== false) return key;
		const nested = findRejectedSchemaKey(child);
		if (nested) return nested;
	}
	return undefined;
}

// biome-ignore lint/suspicious/noExplicitAny: provider request bodies are asserted field by field
function claudeRejection(body: any) {
	if (["any", "tool"].includes(body.tool_choice?.type))
		return "tool_choice forces tool use";
	if (body.temperature !== undefined || body.top_p !== undefined)
		return "sampling parameters are not supported";
	if (body.messages.at(-1)?.role !== "user")
		return "the conversation must end with a user message";
	if (
		body.messages.some(
			(message: { content: unknown[] | string }) =>
				message.content.length === 0,
		)
	)
		return "messages must have non-empty content";
	const key = findRejectedSchemaKey(body.output_config?.format?.schema);
	return key ? `output_config.format.schema: ${key} is not supported` : null;
}

// The request rules of OpenRouter that differ from OpenAI's.
// biome-ignore lint/suspicious/noExplicitAny: provider request bodies are asserted field by field
function openRouterRejection(body: any) {
	if (body.store !== false) return "store must be false";
	if (["required", "any"].includes(body.tool_choice?.type ?? body.tool_choice))
		return "tool_choice forces tool use";
	for (const item of body.input) {
		if (item.role === "assistant" && !(item.id && item.status))
			return "assistant messages need an id and a status";
		if (item.role === "assistant" && !Array.isArray(item.content))
			return "assistant content must be a list";
	}
	const key = findRejectedSchemaKey(body.text?.format?.schema);
	return key ? `text.format.schema: ${key} is not supported` : null;
}

// The request rules of Google's Interactions API that differ from the others'.
// biome-ignore lint/suspicious/noExplicitAny: provider request bodies are asserted field by field
function geminiRejection(body: any, request: Request) {
	if (request.headers.has("authorization")) return "a key is not a token";
	if (body.store !== false) return "Google would keep the request";
	if (body.generation_config?.top_k !== undefined)
		return "top_k is not supported";
	if (body.input.at(-1)?.type === "model_output")
		return "the input must end with a user's step";
	const calls = body.input.filter(
		(step: { type: string }) => step.type === "function_call",
	);
	for (const call of calls) {
		if (body.input[body.input.indexOf(call) - 1]?.type !== "thought")
			return "a tool call lost its thought";
	}
	const format = body.response_format;
	if (
		format &&
		!(format.type === "text" && format.mime_type === "application/json")
	)
		return "response_format is not in the documented form";
	return null;
}

export function startFakeProvider(
	provider: ChatModelProvider,
	replies: Reply[],
) {
	const requests: RecordedRequest[] = [];
	const failure = (status: number, message: string, extra = {}, code = "") =>
		Response.json(
			provider === "GOOGLE"
				? { error: { code, message } }
				: provider === "OPENAI"
					? { error: { message, type: "fake_error", code: null } }
					: provider === "OPENROUTER"
						? { error: { code: status, message, metadata: extra } }
						: { type: "error", error: { type: "fake_error", message } },
			{ status, headers: { "retry-after": "0" } },
		);
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			const body = await request.json();
			const id = requests.push({
				path: new URL(request.url).pathname,
				body,
				authorized:
					request.headers.get("authorization") === `Bearer ${FAKE_KEY}` ||
					request.headers.get("x-api-key") === FAKE_KEY ||
					request.headers.get("x-goog-api-key") === FAKE_KEY,
			});
			const reply = replies[id - 1];
			if (!reply) return failure(400, "unexpected extra request");
			if ("body" in reply)
				return Response.json(reply.body, { status: reply.status });
			if ("status" in reply)
				return failure(reply.status, reply.message, reply.metadata, reply.code);
			if ("raw" in reply) return Response.json(reply.raw);
			if (provider === "OPENROUTER") {
				const rejection = openRouterRejection(body);
				if (rejection) return failure(400, rejection);
			}
			if (provider === "GOOGLE") {
				const rejection = geminiRejection(body, request);
				if (rejection) return failure(400, rejection);
				return Response.json(geminiReply(reply, id));
			}
			if (provider !== "ANTHROPIC")
				return Response.json(openAIReply(reply, id));
			const rejection = claudeRejection(body);
			if (rejection) return failure(400, rejection);
			return Response.json(claudeReply(reply, id));
		},
	});
	return {
		requests,
		baseURL: `http://127.0.0.1:${server.port}${["ANTHROPIC", "GOOGLE"].includes(provider) ? "" : "/v1"}`,
		stop: () => server.stop(true),
	};
}
