import { afterEach, expect, spyOn, test } from "bun:test";
import { createRetryingFetch } from "./retrying-fetch";

const restores: Array<() => void> = [];
afterEach(() => {
	for (const restore of restores.splice(0)) restore();
});

/** Runs the waits at once, on a clock that moves by each wait. */
function skipWaits() {
	const waits: number[] = [];
	let now = 0;
	const timer = spyOn(globalThis, "setTimeout").mockImplementation(((
		run: () => void,
		ms: number,
	) => {
		waits.push(ms);
		now += ms;
		queueMicrotask(run);
		return 0;
	}) as unknown as typeof setTimeout);
	const clock = spyOn(Date, "now").mockImplementation(() => now);
	restores.push(
		() => timer.mockRestore(),
		() => clock.mockRestore(),
	);
	return {
		waits,
		pass: (ms: number) => {
			now += ms;
		},
	};
}

function sender(reply: () => Response) {
	const send = Object.assign(
		async () => {
			send.calls++;
			return reply();
		},
		{ calls: 0 },
	);
	return send;
}

const away = (headers = {}) => new Response("away", { status: 503, headers });

test("four attempts wait 10.5 seconds together", async () => {
	const { waits } = skipWaits();
	const send = sender(away);
	const response = await createRetryingFetch(send)("http://x");
	expect(response.status).toBe(503);
	expect(await response.text()).toBe("away");
	expect(send.calls).toBe(4);
	expect(waits).toEqual([1_500, 3_000, 6_000]);
});

test("no attempt starts more than 20 seconds after the first", async () => {
	const { waits, pass } = skipWaits();
	const send = sender(() => {
		pass(9_000);
		return away();
	});
	await createRetryingFetch(send)("http://x");
	expect(send.calls).toBe(2);
	expect(waits).toEqual([1_500]);
});

test("the provider's own wait is kept when it fits, and ends the attempts when not", async () => {
	const { waits } = skipWaits();
	const short = sender(() => away({ "retry-after": "8" }));
	await createRetryingFetch(short)("http://x");
	expect(waits).toEqual([8_000, 8_000]);
	const long = sender(() => away({ "retry-after": "60" }));
	await createRetryingFetch(long)("http://x");
	expect(long.calls).toBe(1);
});

test("an error that no wait changes is returned at once", async () => {
	for (const response of [
		new Response("bad", { status: 400 }),
		Response.json({ error: { code: "insufficient_quota" } }, { status: 429 }),
	]) {
		const send = sender(() => response);
		expect(await createRetryingFetch(send)("http://x")).toBe(response);
		expect(send.calls).toBe(1);
	}
});

test("a canceled request is not tried again", async () => {
	const canceled = new AbortController();
	const send = sender(away);
	const result = createRetryingFetch(send)("http://x", {
		signal: canceled.signal,
	}).catch((error) => error);
	setTimeout(() => canceled.abort(new Error("canceled")), 5);
	expect((await result).message).toBe("canceled");
	expect(send.calls).toBe(1);
});
