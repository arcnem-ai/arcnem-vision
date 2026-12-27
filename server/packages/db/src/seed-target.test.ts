import { describe, expect, test } from "bun:test";
import { assertSeedTargetAllowed } from "./seed-target";

const url = (host: string) => `postgres://postgres:secret@${host}/postgres`;

describe("assertSeedTargetAllowed", () => {
	test("allows a database of this machine", () => {
		for (const host of [
			"localhost:5480",
			"127.0.0.1:5480",
			"[::1]:5480",
			"host.docker.internal:5480",
		]) {
			expect(() => assertSeedTargetAllowed(url(host), {})).not.toThrow();
		}
		expect(() =>
			assertSeedTargetAllowed("postgres:///postgres?host=/tmp", {}),
		).not.toThrow();
	});

	test("refuses another host and does not print the password", () => {
		let message = "";
		try {
			assertSeedTargetAllowed(url("db.example.com"), {});
		} catch (error) {
			message = (error as Error).message;
		}
		expect(message).toContain('"db.example.com" is not a local host');
		expect(message).not.toContain("secret");
	});

	test("reads the host that pg connects to", () => {
		for (const [databaseURL, env] of [
			[`${url("localhost")}?host=db.example.com`, {}],
			["postgres:///postgres", { PGHOST: "db.example.com" }],
			["not an address", {}],
		] as const) {
			expect(() => assertSeedTargetAllowed(databaseURL, env)).toThrow();
		}
	});

	test("allows another host when the flag is set", () => {
		expect(() =>
			assertSeedTargetAllowed(url("db.example.com"), {
				SEED_ALLOW_REMOTE_DATABASE: "true",
			}),
		).not.toThrow();
	});
});
