import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { HonoServerContext } from "@/types/serverContext";

// What the log keeps of an error and its causes. A failed query's message ends
// with its parameters, and a provider's message can repeat a key, so neither is
// logged.
export function describeErrorForLog(error: unknown) {
	const chain: Error[] = [];
	for (
		let current = error;
		current instanceof Error && !chain.includes(current);
		current = current.cause
	) {
		chain.push(current);
	}
	if (chain.length === 0) return { name: typeof error };

	const fromProvider = chain.some(
		(cause) => "headers" in cause && "status" in cause,
	);
	const causes = chain.map((cause) => ({
		name: cause.name,
		...("code" in cause ? { code: cause.code } : {}),
		...("status" in cause ? { status: cause.status } : {}),
		...(fromProvider ? {} : { message: cause.message.split("\nparams:")[0] }),
	}));
	const stack = chain[0]?.stack
		?.split("\n")
		.filter((line) => /^\s+at /.test(line))
		.join("\n");
	return { causes, stack };
}

// The API's last error handler: the caller gets plain words, the log the detail.
export function handleUnexpectedError(
	error: Error,
	c: Context<HonoServerContext>,
) {
	if (error instanceof HTTPException) return error.getResponse();
	console.error("Request failed", {
		requestId: c.get("requestId" as never),
		method: c.req.method,
		path: c.req.path,
		...describeErrorForLog(error),
	});
	return c.json(
		{ message: "Something went wrong on our side. Please try again." },
		500,
	);
}
