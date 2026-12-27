import { afterEach, expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { dashboardModelsRouter } from "./models";

const active = "019f0400-0000-7000-8000-000000000001";
const other = "019f0400-0000-7000-8000-000000000002";

// OpenRouter answers "no such model", which proves that a request got past the
// permission and input checks without a call to the real service.
const lookup = spyOn(globalThis, "fetch");
afterEach(() => lookup.mockReset());

function addModel(role: string, modelId: unknown, otherRole = "member") {
	lookup.mockImplementation(
		(async () =>
			new Response(null, { status: 404 })) as unknown as typeof fetch,
	);
	const variables = {
		session: { id: "session", userId: "user", activeOrganizationId: active },
		user: { id: "user", email: "test@example.com" },
		dbClient: {
			select: () => ({
				from: () => ({
					innerJoin: () => ({
						where: async () => [
							{ organizationId: other, role: otherRole },
							{ organizationId: active, role },
						],
					}),
				}),
			}),
		},
	};
	const app = new Hono<{ Variables: typeof variables }>();
	app.use("*", async (c, next) => {
		c.set("session", variables.session);
		c.set("user", variables.user);
		c.set("dbClient", variables.dbClient);
		await next();
	});
	app.route("/api", dashboardModelsRouter);
	return app.request("/api/dashboard/models/openrouter", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ modelId }),
	});
}

test("a member cannot add a model, also when they own another organization", async () => {
	for (const otherRole of ["member", "owner"]) {
		const response = await addModel("member", "vendor/model", otherRole);
		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({
			message: "Only an owner or admin of your organization can add a model.",
		});
	}
	expect(lookup).not.toHaveBeenCalled();
});

test("an owner and an admin can add a model", async () => {
	for (const role of ["owner", "admin"]) {
		const response = await addModel(role, "vendor/model");
		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({
			message: "OpenRouter has no model named vendor/model.",
		});
	}
});

test("a badly formed model ID is answered with one sentence", async () => {
	for (const modelId of ["mistral", "", `vendor/${"x".repeat(300)}`, 7]) {
		const response = await addModel("owner", modelId);
		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({
			message:
				"Enter the model's ID on OpenRouter, such as mistralai/mistral-5-flash.",
		});
	}
	expect(lookup).not.toHaveBeenCalled();
});
