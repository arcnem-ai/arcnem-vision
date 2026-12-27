// What the documents, CI and the pre-commit hook must keep true about the code.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CONDITION_OPERATORS } from "../packages/shared/src/dashboard/workflow-normalization-shared";

const root = resolve(import.meta.dir, "../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const docs = "server/packages/site/src/content/docs";

describe("documents", () => {
	test("give the number of OAuth MCP tools", () => {
		const count = read("server/packages/api/src/lib/mcp-server.ts").match(
			/^\ttool\($/gm,
		)?.length;
		expect(count).toBeGreaterThan(0);
		expect(read("README.md")).toContain(`the ${count} tools`);
		expect(read("README.ja.md")).toContain(`${count} 個のツール`);
	});

	test("describe Arcnem Vision with the same words", () => {
		for (const [home, readme] of [
			[`${docs}/index.mdx`, "README.md"],
			[`${docs}/ja/index.mdx`, "README.ja.md"],
		]) {
			const page = read(home);
			const description = page.match(/^description: (.+)$/m)?.[1];
			expect(description).toStartWith("Arcnem Vision");
			expect(page).toContain(`  tagline: ${description}`);
			// The first paragraph under the header.
			expect(read(readme).split("\n---\n\n")[1]?.split("\n")[0]).toBe(
				description,
			);
		}
	});

	test("in Japanese list every Service API route of the English ones", () => {
		for (const [english, japanese] of [
			["README.md", "README.ja.md"],
			[`${docs}/reference/api.md`, `${docs}/ja/reference/api.md`],
		]) {
			const routes = (path: string) =>
				[
					...new Set(
						read(path).match(/(GET|POST|DELETE) +\/api\/service\/[\w/:-]+/g),
					),
				].map((route) => route.replace(/ +/, " "));
			const translated = routes(japanese);
			for (const route of routes(english)) {
				expect(translated, `${japanese} lacks ${route}`).toContain(route);
			}
		}
		expect(read("README.ja.md")).toContain("make live-service-test");
	});

	test("name every condition operator", () => {
		for (const path of [
			`${docs}/guides/oauth-mcp.md`,
			`${docs}/ja/guides/oauth-mcp.md`,
		]) {
			for (const operator of CONDITION_OPERATORS) {
				expect(read(path), `${path} lacks ${operator}`).toContain(
					`\`${operator}\``,
				);
			}
		}
	});

	test("use the S3 region of the env example", () => {
		const region = read("server/packages/api/.env.example").match(
			/^S3_REGION=.+$/m,
		)?.[0];
		for (const path of [
			`${docs}/getting-started.md`,
			`${docs}/ja/getting-started.md`,
		]) {
			expect(read(path)).toContain(`- \`${region}\``);
		}
	});

	test("say how long the agents' download links last", () => {
		const minutes = read("models/agents/jobs/document_urls.go").match(
			/documentURLTTL = (\d+) \* time\.Minute/,
		)?.[1];
		expect(read("SECURITY.md")).toContain(`${minutes} minutes`);
	});

	test("name every schema file in AGENTS.md", () => {
		const files = readdirSync(
			join(root, "server/packages/db/src/schema"),
		).filter((file) => /^(?!index)\w+\.ts$/.test(file));
		for (const file of files) {
			expect(read("AGENTS.md")).toContain(`\`${file}\``);
		}
	});
});

describe("CI", () => {
	// The Go tests read the migrations, which are outside their modules, so a
	// cached result would hide a change to them.
	test("never takes a Go test result from the cache", () => {
		expect(read("scripts/check")).toContain("go test -count=1 ./...");
	});

	test("runs the parts and the images of scripts/check", () => {
		const check = read("scripts/check");
		const workflow = read(".github/workflows/tests.yml");
		const parts = check.match(/^parts="(.+)"$/m)?.[1]?.split(" ");
		const called = [...workflow.matchAll(/run: scripts\/check (\S+)$/gm)];
		expect(called.map(([, part]) => part).sort()).toEqual(parts?.sort());
		const images = [...workflow.matchAll(/^ +image: (\S+)$/gm)];
		expect(images.length).toBeGreaterThan(0);
		for (const [, image] of images) expect(check).toContain(image);
	});
});

describe("pre-commit hook", () => {
	// Runs the hook in a throwaway repository that borrows the server's Biome.
	function commitWithHook(unstaged: string) {
		const repository = mkdtempSync(join(tmpdir(), "pre-commit-"));
		const git = (...args: string[]) =>
			spawnSync("git", args, { cwd: repository, encoding: "utf8" }).stdout;
		try {
			mkdirSync(join(repository, "server"));
			symlinkSync(
				join(root, "server/node_modules"),
				join(repository, "server/node_modules"),
			);
			writeFileSync(join(repository, "server/.gitignore"), "node_modules\n");
			writeFileSync(
				join(repository, "server/biome.json"),
				read("server/biome.json"),
			);
			// A name that git would read as a pattern.
			const file = join(repository, "server/[id].ts");
			git("init", "--quiet");
			writeFileSync(file, "export const value   =   'one'\n");
			git("add", ".");
			if (unstaged) writeFileSync(file, unstaged, { flag: "a" });
			const hook = spawnSync("sh", ["-e", join(root, ".husky/pre-commit")], {
				cwd: repository,
				encoding: "utf8",
			});
			return { status: hook.status, staged: git("show", ":server/[id].ts") };
		} finally {
			rmSync(repository, { recursive: true, force: true });
		}
	}

	test("stages what it fixes", () => {
		expect(commitWithHook("")).toEqual({
			status: 0,
			staged: 'export const value = "one";\n',
		});
	});

	test("never stages the rest of a partly staged file", () => {
		const { status, staged } = commitWithHook("export const two = 2;\n");
		expect(status).not.toBe(0);
		expect(staged).toBe("export const value   =   'one'\n");
	});
});
