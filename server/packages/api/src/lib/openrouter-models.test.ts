import { afterEach, expect, test } from "bun:test";
import type { PGDB } from "@arcnem-vision/db/server";
import {
	addOpenRouterModel,
	describeOpenRouterModel,
} from "./openrouter-models";

const everything = {
	supported_parameters: [
		"tools",
		"tool_choice",
		"structured_outputs",
		"reasoning",
	],
	supports_tool_choice: {
		none: true,
		auto: true,
		required: true,
		function: true,
	},
};
const noForcedTool = {
	...everything,
	supports_tool_choice: {
		none: true,
		auto: true,
		required: false,
		function: false,
	},
};
const model = (changes = {}, architecture = {}) => ({
	data: {
		id: "vendor/model",
		architecture: {
			input_modalities: ["text", "image"],
			output_modalities: ["text"],
			...architecture,
		},
		endpoints: ["/api/v1/chat/completions", "/api/v1/responses"],
		...changes,
	},
});

const stops: Array<() => unknown> = [];
afterEach(async () => {
	for (const stop of stops.splice(0)) await stop();
});

function start(replies: Record<string, unknown>) {
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(request) {
			// Model data is public, so a key is never sent.
			if (request.headers.has("authorization"))
				return new Response(null, { status: 500 });
			const reply = replies[new URL(request.url).pathname];
			if (typeof reply === "number")
				return new Response("private", { status: reply });
			return reply
				? Response.json(reply)
				: Response.json({ error: { code: 404 } }, { status: 404 });
		},
	});
	stops.push(() => server.stop(true));
	return `http://127.0.0.1:${server.port}`;
}

const zdr = {
	data: [
		{
			model_id: "vendor/model",
			provider_name: "Strict",
			safety_retention: false,
			...noForcedTool,
		},
		{
			model_id: "vendor/model",
			provider_name: "Strict",
			safety_retention: false,
			...noForcedTool,
		},
		{
			model_id: "vendor/model",
			provider_name: "Keeps for abuse checks",
			safety_retention: true,
			supported_parameters: ["tools"],
			supports_tool_choice: null,
		},
		{
			model_id: "vendor/other",
			provider_name: "Other",
			safety_retention: false,
			...everything,
		},
	],
};
const hosts = {
	data: { endpoints: [{ provider_name: "Open", ...everything }] },
};

test("under zero data retention, only its hosts count", async () => {
	const baseURL = start({
		"/model/vendor/model": model(),
		"/models/vendor/model/endpoints": hosts,
		"/endpoints/zdr": zdr,
	});
	expect(await describeOpenRouterModel("vendor/model", "zdr", baseURL)).toEqual(
		{
			id: "vendor/model",
			record: {
				input_modalities: ["text", "image"],
				hosts: [
					{
						name: "Strict",
						supports: ["tools", "structured_output", "reasoning"],
						safety_retention: false,
					},
					{
						name: "Keeps for abuse checks",
						supports: ["tools"],
						safety_retention: true,
					},
				],
			},
		},
	);
	const open = await describeOpenRouterModel("vendor/model", "deny", baseURL);
	expect(open.record.hosts).toEqual([
		{
			name: "Open",
			supports: ["tools", "forced_tool", "structured_output", "reasoning"],
			safety_retention: false,
		},
	]);
});

test("refuses models that nodes cannot use, and says why", async () => {
	const describeWith = (
		replies: Record<string, unknown>,
		policy: "zdr" | "allow" = "zdr",
	) => describeOpenRouterModel("vendor/model", policy, start(replies));

	await expect(describeWith({})).rejects.toMatchObject({
		status: 404,
		message: "OpenRouter has no model named vendor/model.",
	});
	for (const unusable of [
		model({ endpoints: ["/api/v1/batches"] }),
		model({}, { output_modalities: ["image"] }),
	]) {
		await expect(
			describeWith({ "/model/vendor/model": unusable }),
		).rejects.toMatchObject({
			status: 400,
			message: expect.stringContaining("does not answer with text"),
		});
	}
	await expect(
		describeWith({
			"/model/vendor/model": model(),
			"/endpoints/zdr": { data: [] },
		}),
	).rejects.toMatchObject({
		status: 400,
		message: expect.stringContaining("no host with zero data retention"),
	});
	await expect(
		describeWith(
			{
				"/model/vendor/model": model(),
				"/models/vendor/model/endpoints": { data: { endpoints: [] } },
			},
			"allow",
		),
	).rejects.toMatchObject({
		status: 400,
		message: expect.stringContaining("lists no hosts"),
	});
	for (const broken of [500, { data: {} }]) {
		await expect(
			describeWith({ "/model/vendor/model": broken }),
		).rejects.toMatchObject({
			status: 502,
			message: "OpenRouter's model data could not be read. Please try again.",
		});
	}
});

test("stores the model with OpenRouter's name and what it can do", async () => {
	const baseURL = start({
		"/model/vendor/Model": model(),
		"/endpoints/zdr": zdr,
	});
	const stored: unknown[] = [];
	const db = {
		insert: () => ({
			values: (values: unknown) => {
				stored.push(values);
				return {
					onConflictDoUpdate: () => ({ returning: async () => [{ id: "id" }] }),
				};
			},
		}),
	} as unknown as PGDB;
	const added = await addOpenRouterModel(db, "vendor/Model", baseURL);
	expect(added).toMatchObject({ id: "id", name: "vendor/model" });
	expect(stored).toEqual([
		{
			provider: "OPENROUTER",
			name: "vendor/model",
			type: "chat",
			config: { openrouter: added.openRouter },
		},
	]);
});
