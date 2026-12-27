import { idInput } from "@arcnem-vision/shared";
import type { Context } from "hono";
import { z } from "zod";
import type { HonoServerContext } from "@/types/serverContext";

type SafeParseResult<T> =
	| { success: true; data: T }
	| { success: false; error: { issues: Array<{ message: string }> } };

type Schema<T> = {
	safeParse: (value: unknown) => SafeParseResult<T>;
};

export async function readValidatedBody<T>(
	c: Context<HonoServerContext>,
	schema: Schema<T>,
) {
	let payload: unknown;
	try {
		payload = await c.req.json();
	} catch {
		return {
			ok: false as const,
			response: c.json({ message: "Invalid JSON request body" }, 400),
		};
	}

	const parsed = schema.safeParse(payload);
	if (!parsed.success) {
		return {
			ok: false as const,
			response: c.json(
				{ message: parsed.error.issues[0]?.message ?? "Invalid request body" },
				400,
			),
		};
	}

	return {
		ok: true as const,
		data: parsed.data,
	};
}

export function readValidatedInput<T>(schema: Schema<T>, payload: unknown) {
	const parsed = schema.safeParse(payload);
	if (!parsed.success) {
		return {
			ok: false as const,
			message: parsed.error.issues[0]?.message ?? "Invalid request",
		};
	}

	return {
		ok: true as const,
		data: parsed.data,
	};
}

// Reads an id from the path or the query, where no body schema checks it.
export function readId(
	c: Context<HonoServerContext>,
	name: string,
	value: string | undefined,
) {
	const parsed = readValidatedInput(idInput(name), value?.trim());
	return parsed.ok
		? { ok: true as const, id: parsed.data }
		: {
				ok: false as const,
				response: c.json({ message: parsed.message }, 400),
			};
}

// Reads the name of a project, a key or an organization. The dashboard shows
// the message to the person who typed the name.
export function readDisplayName(
	c: Context<HonoServerContext>,
	field: string,
	value: string,
) {
	const parsed = readValidatedInput(
		z
			.string()
			.trim()
			.min(1, `${field} is required.`)
			.max(80, `${field} must be 80 characters or fewer.`),
		value,
	);
	return parsed.ok
		? { ok: true as const, name: parsed.data }
		: {
				ok: false as const,
				response: c.json({ message: parsed.message }, 400),
			};
}
