import { describe, expect, test } from "bun:test";
import type { PGDB } from "@arcnem-vision/db/server";
import {
	evaluateAPIKeyRateLimit,
	verifyAndConsumeAPIKey,
	verifyAndConsumeAPIKeyForDebugMode,
} from "./api-keys";

const baseRow = {
	id: "key-1",
	userId: "user-1",
	organizationId: "org-1",
	projectId: "project-1",
	agentGraphId: "graph-1",
	kind: "workflow",
	permissions: JSON.stringify({ workflows: ["execute"] }),
	metadata: JSON.stringify({ source: "test" }),
	enabled: true,
	expiresAt: null,
	rateLimitEnabled: true,
	rateLimitTimeWindow: 60_000,
	rateLimitMax: 2,
	requestCount: 0,
	rateLimitWindowStartedAt: null as Date | null,
};

function buildFakeDB(
	responses: Array<{
		rows: Array<Record<string, unknown>>;
	}>,
) {
	const queuedResponses = [...responses];
	const calls: unknown[] = [];

	const db = {
		transaction: async <T>(
			callback: (tx: {
				execute: (
					query: unknown,
				) => Promise<{ rows: Array<Record<string, unknown>> }>;
				update: (table: unknown) => {
					set: (values: Record<string, unknown>) => {
						where: (
							clause: unknown,
						) => Promise<{ rows: Array<Record<string, unknown>> }>;
					};
				};
			}) => Promise<T>,
		) =>
			callback({
				execute: async (query: unknown) => {
					calls.push(query);
					return queuedResponses.shift() ?? { rows: [] };
				},
				update: (table: unknown) => ({
					set: (values: Record<string, unknown>) => ({
						where: async (clause: unknown) => {
							calls.push({ type: "update", table, values, clause });
							return queuedResponses.shift() ?? { rows: [] };
						},
					}),
				}),
			}),
	} as unknown as PGDB;

	return { db, calls };
}

describe("evaluateAPIKeyRateLimit", () => {
	test("allows the first request in a window", () => {
		const now = new Date("2026-04-16T00:00:00.000Z");
		const result = evaluateAPIKeyRateLimit(baseRow, now);

		expect(result).toEqual({
			allowed: true,
			rateLimitWindowStartedAt: now,
			requestCount: 1,
			retryAfterMs: null,
		});
	});

	test("increments requests within the same window", () => {
		const now = new Date("2026-04-16T00:00:30.000Z");
		const result = evaluateAPIKeyRateLimit(
			{
				...baseRow,
				requestCount: 1,
				rateLimitWindowStartedAt: new Date("2026-04-16T00:00:00.000Z"),
			},
			now,
		);

		expect(result).toEqual({
			allowed: true,
			rateLimitWindowStartedAt: new Date("2026-04-16T00:00:00.000Z"),
			requestCount: 2,
			retryAfterMs: null,
		});
	});

	test("resets the counter after the window elapses", () => {
		const now = new Date("2026-04-16T00:01:01.000Z");
		const result = evaluateAPIKeyRateLimit(
			{
				...baseRow,
				requestCount: 2,
				rateLimitWindowStartedAt: new Date("2026-04-16T00:00:00.000Z"),
			},
			now,
		);

		expect(result).toEqual({
			allowed: true,
			rateLimitWindowStartedAt: now,
			requestCount: 1,
			retryAfterMs: null,
		});
	});

	test("never refuses steady traffic below the limit per window", () => {
		const start = new Date("2026-04-16T00:00:00.000Z").getTime();
		let row = { ...baseRow };
		const refusedAt: number[] = [];
		for (let seconds = 0; seconds <= 300; seconds += 40) {
			const result = evaluateAPIKeyRateLimit(
				row,
				new Date(start + seconds * 1000),
			);
			if (!result.allowed) refusedAt.push(seconds);
			row = { ...row, ...result };
		}

		expect(refusedAt).toEqual([]);
	});

	test("rejects requests once the window quota is exhausted", () => {
		const now = new Date("2026-04-16T00:00:10.000Z");
		const result = evaluateAPIKeyRateLimit(
			{
				...baseRow,
				requestCount: 2,
				rateLimitWindowStartedAt: new Date("2026-04-16T00:00:00.000Z"),
			},
			now,
		);

		expect(result).toEqual({
			allowed: false,
			rateLimitWindowStartedAt: new Date("2026-04-16T00:00:00.000Z"),
			requestCount: 2,
			retryAfterMs: 50_000,
		});
	});

	test("skips counter increments when per-key limits are disabled", () => {
		const now = new Date("2026-04-16T00:00:10.000Z");
		const result = evaluateAPIKeyRateLimit(
			{
				...baseRow,
				rateLimitEnabled: false,
				requestCount: 12,
				rateLimitWindowStartedAt: new Date("2026-04-16T00:00:00.000Z"),
			},
			now,
		);

		expect(result).toEqual({
			allowed: true,
			rateLimitWindowStartedAt: new Date("2026-04-16T00:00:00.000Z"),
			requestCount: 12,
			retryAfterMs: null,
		});
	});
});

describe("verifyAndConsumeAPIKey", () => {
	test("returns unauthorized when the API key does not exist", async () => {
		const { db, calls } = buildFakeDB([{ rows: [] }]);

		const result = await verifyAndConsumeAPIKey(db, "missing-key");

		expect(result).toEqual({
			ok: false,
			status: 401,
			message: "Unauthorized",
		});
		expect(calls).toHaveLength(1);
	});

	test("saves the incremented counter and request time for an allowed request", async () => {
		const now = new Date("2026-04-16T00:00:30.000Z");
		const { db, calls } = buildFakeDB([
			{
				rows: [
					{
						...baseRow,
						requestCount: 1,
						rateLimitWindowStartedAt: new Date("2026-04-16T00:00:00.000Z"),
					},
				],
			},
			{ rows: [] },
		]);

		const result = await verifyAndConsumeAPIKey(db, "valid-key", now);

		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.apiKey.id).toBe(baseRow.id);
			expect(result.apiKey.organizationId).toBe(baseRow.organizationId);
			expect(result.usage).toEqual({ lastRequest: now, requestCount: 2 });
		}
		expect(calls[1]).toMatchObject({
			type: "update",
			values: {
				lastRequest: now,
				rateLimitWindowStartedAt: new Date("2026-04-16T00:00:00.000Z"),
				requestCount: 2,
				updatedAt: now,
			},
		});
	});

	test("rejects disabled and expired keys without touching the record", async () => {
		const now = new Date("2026-04-16T00:00:30.000Z");
		for (const row of [
			{ ...baseRow, enabled: false },
			{ ...baseRow, expiresAt: new Date("2026-04-16T00:00:30.000Z") },
			{ ...baseRow, expiresAt: "2026-04-15T00:00:00.000Z" },
		]) {
			const { db, calls } = buildFakeDB([{ rows: [row] }]);

			const result = await verifyAndConsumeAPIKey(db, "blocked-key", now);

			expect(result).toEqual({
				ok: false,
				status: 401,
				message: "Unauthorized",
			});
			expect(calls).toHaveLength(1);
		}
	});

	test("returns 429 without updating the record when the key is over limit", async () => {
		const { db, calls } = buildFakeDB([
			{
				rows: [
					{
						...baseRow,
						requestCount: 2,
						rateLimitWindowStartedAt: new Date("2026-04-16T00:00:00.000Z"),
					},
				],
			},
		]);

		const result = await verifyAndConsumeAPIKey(
			db,
			"limited-key",
			new Date("2026-04-16T00:00:10.000Z"),
		);

		expect(result).toEqual({
			ok: false,
			status: 429,
			message: "Rate limit exceeded",
			retryAfterSeconds: 50,
		});
		expect(calls).toHaveLength(1);
	});
});

describe("verifyAndConsumeAPIKeyForDebugMode", () => {
	test("updates usage for a matching key without rate-limit enforcement", async () => {
		const { db, calls } = buildFakeDB([
			{
				rows: [
					{
						...baseRow,
						requestCount: 12,
						rateLimitWindowStartedAt: new Date("2026-04-16T00:00:00.000Z"),
					},
				],
			},
			{ rows: [] },
		]);

		const now = new Date("2026-04-16T00:00:10.000Z");
		const result = await verifyAndConsumeAPIKeyForDebugMode(
			db,
			"debug-key",
			now,
		);

		expect(result?.apiKey.id).toBe(baseRow.id);
		expect(result?.usage).toEqual({ lastRequest: now, requestCount: 13 });
		expect(calls[1]).toMatchObject({
			type: "update",
			values: { lastRequest: now, requestCount: 13, updatedAt: now },
		});
	});

	test("still returns disabled keys in debug mode so local dev flows keep working", async () => {
		const { db, calls } = buildFakeDB([
			{
				rows: [
					{
						...baseRow,
						enabled: false,
					},
				],
			},
			{ rows: [] },
		]);

		const result = await verifyAndConsumeAPIKeyForDebugMode(db, "debug-key");

		expect(result?.apiKey.id).toBe(baseRow.id);
		expect(calls).toHaveLength(2);
	});
});
