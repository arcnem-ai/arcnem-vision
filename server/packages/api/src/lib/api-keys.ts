import { schema } from "@arcnem-vision/db";
import type { PGDB } from "@arcnem-vision/db/server";
import {
	type APIKeyKind,
	type APIKeyPermissionDomain,
	type APIKeyPermissions,
	hashAPIKey,
	resolveAPIKeyPermissions,
} from "@arcnem-vision/shared";
import { eq, sql } from "drizzle-orm";

const { apikeys, projects } = schema;

export type {
	APIKeyKind,
	APIKeyPermissionDomain,
	APIKeyPermissions,
} from "@arcnem-vision/shared";

export type VerifiedAPIKey = {
	id: string;
	userId: string;
	organizationId: string;
	projectId: string;
	agentGraphId: string | null;
	kind: APIKeyKind;
	permissions: APIKeyPermissions;
	metadata: Record<string, unknown> | null;
};

export type APIKeyUsage = {
	lastRequest: Date;
	requestCount: number;
};

type StoredAPIKeyRow = {
	id: string;
	userId: string;
	organizationId: string;
	projectId: string;
	agentGraphId: string | null;
	kind: string | null;
	permissions: string | null;
	metadata: string | null;
	enabled: boolean;
	projectArchived: boolean;
	expiresAt: Date | string | null;
	rateLimitEnabled: boolean;
	rateLimitTimeWindow: number;
	rateLimitMax: number;
	requestCount: number;
	rateLimitWindowStartedAt: Date | string | null;
};

export type APIKeyRateLimitOutcome = {
	allowed: boolean;
	rateLimitWindowStartedAt: Date | null;
	requestCount: number;
	retryAfterMs: number | null;
};

export type VerifiedAPIKeyRequestResult =
	| {
			ok: true;
			apiKey: VerifiedAPIKey;
			usage: APIKeyUsage;
	  }
	| {
			ok: false;
			status: 401 | 429;
			message: string;
			retryAfterSeconds?: number;
	  };

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return Boolean(
		value &&
			typeof value === "object" &&
			!Array.isArray(value) &&
			(Object.getPrototypeOf(value) === Object.prototype ||
				Object.getPrototypeOf(value) === null),
	);
}

function parseJSONRecord(value: string | null): Record<string, unknown> | null {
	if (!value) {
		return null;
	}

	try {
		const parsed = JSON.parse(value);
		return isPlainObject(parsed) ? parsed : null;
	} catch {
		return null;
	}
}

function normalizeKind(value: string | null): APIKeyKind {
	return value === "service" ? "service" : "workflow";
}

function toVerifiedAPIKey(row: {
	id: string;
	userId: string;
	organizationId: string;
	projectId: string;
	agentGraphId: string | null;
	kind: string | null;
	permissions: string | null;
	metadata: string | null;
}): VerifiedAPIKey {
	return {
		id: row.id,
		userId: row.userId,
		organizationId: row.organizationId,
		projectId: row.projectId,
		agentGraphId: row.agentGraphId,
		kind: normalizeKind(row.kind),
		permissions: resolveAPIKeyPermissions(
			row.permissions,
			normalizeKind(row.kind),
		),
		metadata: parseJSONRecord(row.metadata),
	};
}

function toDate(value: Date | string | null): Date | null {
	if (!value) {
		return null;
	}

	if (value instanceof Date) {
		return value;
	}

	// Raw queries return timestamp columns as UTC text without a zone.
	const parsed = new Date(value.endsWith("Z") ? value : `${value}Z`);
	return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function evaluateAPIKeyRateLimit(
	input: Pick<
		StoredAPIKeyRow,
		| "rateLimitEnabled"
		| "rateLimitTimeWindow"
		| "rateLimitMax"
		| "requestCount"
		| "rateLimitWindowStartedAt"
	>,
	now = new Date(),
): APIKeyRateLimitOutcome {
	const windowStartedAt = toDate(input.rateLimitWindowStartedAt);
	if (!input.rateLimitEnabled) {
		return {
			allowed: true,
			rateLimitWindowStartedAt: windowStartedAt,
			requestCount: input.requestCount,
			retryAfterMs: null,
		};
	}

	const elapsedMs = windowStartedAt
		? now.getTime() - windowStartedAt.getTime()
		: null;
	if (elapsedMs === null || elapsedMs >= input.rateLimitTimeWindow) {
		return {
			allowed: true,
			rateLimitWindowStartedAt: now,
			requestCount: 1,
			retryAfterMs: null,
		};
	}

	if (input.requestCount >= input.rateLimitMax) {
		return {
			allowed: false,
			rateLimitWindowStartedAt: windowStartedAt,
			requestCount: input.requestCount,
			retryAfterMs: input.rateLimitTimeWindow - elapsedMs,
		};
	}

	return {
		allowed: true,
		rateLimitWindowStartedAt: windowStartedAt,
		requestCount: input.requestCount + 1,
		retryAfterMs: null,
	};
}

export async function verifyAndConsumeAPIKey(
	dbClient: PGDB,
	rawKey: string,
	now = new Date(),
): Promise<VerifiedAPIKeyRequestResult> {
	const hashedKey = await hashAPIKey(rawKey);

	return dbClient.transaction(async (tx) => {
		const result = await tx.execute(sql`
			SELECT
				${apikeys.id} AS id,
				${apikeys.userId} AS "userId",
				${apikeys.organizationId} AS "organizationId",
				${apikeys.projectId} AS "projectId",
				${apikeys.agentGraphId} AS "agentGraphId",
				${apikeys.kind} AS kind,
				${apikeys.permissions} AS permissions,
				${apikeys.metadata} AS metadata,
				${apikeys.enabled} AS enabled,
				EXISTS (
					SELECT 1
					FROM ${projects}
					WHERE ${projects.id} = ${apikeys.projectId}
						AND ${projects.archivedAt} IS NOT NULL
				) AS "projectArchived",
				${apikeys.expiresAt} AS "expiresAt",
				${apikeys.rateLimitEnabled} AS "rateLimitEnabled",
				${apikeys.rateLimitTimeWindow} AS "rateLimitTimeWindow",
				${apikeys.rateLimitMax} AS "rateLimitMax",
				${apikeys.requestCount} AS "requestCount",
				${apikeys.rateLimitWindowStartedAt} AS "rateLimitWindowStartedAt"
			FROM ${apikeys}
			WHERE ${apikeys.key} = ${hashedKey}
			LIMIT 1
			FOR UPDATE
		`);

		const row = (result.rows[0] ?? null) as StoredAPIKeyRow | null;
		if (!row?.enabled || row.projectArchived) {
			return {
				ok: false as const,
				status: 401 as const,
				message: "Unauthorized",
			};
		}

		const expiresAt = toDate(row.expiresAt);
		if (expiresAt && expiresAt.getTime() <= now.getTime()) {
			return {
				ok: false as const,
				status: 401 as const,
				message: "Unauthorized",
			};
		}

		const rateLimit = evaluateAPIKeyRateLimit(row, now);
		if (!rateLimit.allowed) {
			return {
				ok: false as const,
				status: 429 as const,
				message: "Rate limit exceeded",
				retryAfterSeconds: Math.max(
					1,
					Math.ceil((rateLimit.retryAfterMs ?? 0) / 1000),
				),
			};
		}

		await tx
			.update(apikeys)
			.set({
				lastRequest: now,
				rateLimitWindowStartedAt: rateLimit.rateLimitWindowStartedAt,
				requestCount: rateLimit.requestCount,
				updatedAt: now,
			})
			.where(eq(apikeys.id, row.id));

		return {
			ok: true as const,
			apiKey: toVerifiedAPIKey(row),
			usage: { lastRequest: now, requestCount: rateLimit.requestCount },
		};
	});
}

// Debug mode is local only. It accepts disabled keys, and keys of archived
// projects for the same reason.
export async function verifyAndConsumeAPIKeyForDebugMode(
	dbClient: PGDB,
	rawKey: string,
	now = new Date(),
): Promise<{ apiKey: VerifiedAPIKey; usage: APIKeyUsage } | null> {
	const hashedKey = await hashAPIKey(rawKey);

	return dbClient.transaction(async (tx) => {
		const result = await tx.execute(sql`
			SELECT
				${apikeys.id} AS id,
				${apikeys.userId} AS "userId",
				${apikeys.organizationId} AS "organizationId",
				${apikeys.projectId} AS "projectId",
				${apikeys.agentGraphId} AS "agentGraphId",
				${apikeys.kind} AS kind,
				${apikeys.permissions} AS permissions,
				${apikeys.metadata} AS metadata,
				${apikeys.enabled} AS enabled,
				${apikeys.expiresAt} AS "expiresAt",
				${apikeys.rateLimitEnabled} AS "rateLimitEnabled",
				${apikeys.rateLimitTimeWindow} AS "rateLimitTimeWindow",
				${apikeys.rateLimitMax} AS "rateLimitMax",
				${apikeys.requestCount} AS "requestCount",
				${apikeys.rateLimitWindowStartedAt} AS "rateLimitWindowStartedAt"
			FROM ${apikeys}
			WHERE ${apikeys.key} = ${hashedKey}
			LIMIT 1
			FOR UPDATE
		`);

		const row = (result.rows[0] ?? null) as StoredAPIKeyRow | null;
		if (!row) {
			return null;
		}

		const usage = { lastRequest: now, requestCount: row.requestCount + 1 };
		await tx
			.update(apikeys)
			.set({ ...usage, updatedAt: now })
			.where(eq(apikeys.id, row.id));

		return { apiKey: toVerifiedAPIKey(row), usage };
	});
}

export function apiKeyHasPermission(
	apiKey: VerifiedAPIKey,
	domain: APIKeyPermissionDomain,
	action: string,
) {
	const granted = apiKey.permissions[domain] ?? [];
	return granted.includes("*") || granted.includes(action);
}
