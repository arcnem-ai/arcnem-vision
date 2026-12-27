import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	spyOn,
	test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { schema } from "@arcnem-vision/db";
import type { PGDB } from "@arcnem-vision/db/server";
import {
	type FailingWorkflow,
	failingWorkflowsResponseSchema,
	type Overview,
	overviewSchema,
	type ResultLine,
	type ResultsResponse,
	type RunsResponse,
	resultsResponseSchema,
	runsResponseSchema,
	type WorkflowAgreement,
	workflowAgreementsResponseSchema,
} from "@arcnem-vision/shared";
import type { RedisClient } from "bun";
import { eq, sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Hono } from "hono";
import type { HonoServerContext } from "@/types/serverContext";

// TEST_DATABASE_URL enables this check against a migrated PostgreSQL database.
// Every test runs in a transaction that is rolled back.
const databaseURL = process.env.TEST_DATABASE_URL;
const describePostgres = databaseURL ? describe : describe.skip;

// The route reads the storage settings when it is imported.
let router: Hono<HonoServerContext>;
let restoreRedis: () => void;
// What the open pages hear, with the channel of the organization.
const published: { channel: string; reason: string; runId?: string }[] = [];
beforeEach(() => {
	published.length = 0;
});
afterAll(() => restoreRedis?.());
beforeAll(async () => {
	const redis = spyOn(
		await import("@/clients/redis"),
		"getRedisClient",
	).mockReturnValue({
		publish: async (channel: string, event: string) =>
			published.push({ channel, ...JSON.parse(event) }),
	} as unknown as RedisClient);
	restoreRedis = () => redis.mockRestore();
	process.env.S3_BUCKET ??= "test-bucket";
	router = new Hono<HonoServerContext>();
	router.route(
		"/",
		(await import("./dashboardResults")).dashboardResultsRouter,
	);
	router.route("/", (await import("./dashboardRuns")).dashboardRunsRouter);
	router.route(
		"/",
		(await import("./dashboardWorkflows")).dashboardWorkflowsRouter,
	);
	router.route(
		"/",
		(await import("./dashboardOverview")).dashboardOverviewRouter,
	);
	router.route(
		"/",
		(await import("./dashboardFailingWorkflows"))
			.dashboardFailingWorkflowsRouter,
	);
});

async function withRollback(fn: (db: PGDB) => Promise<void>) {
	const db = drizzle({
		connection: { connectionString: databaseURL },
		casing: "snake_case",
		schema,
	}) as PGDB;
	try {
		await db.transaction(async (tx) => {
			await fn(tx as unknown as PGDB);
			tx.rollback();
		});
	} catch (error) {
		if (!(error instanceof TransactionRollbackError)) throw error;
	} finally {
		await db.$client.end();
	}
}

type NodeInput = {
	nodeKey: string;
	nodeType: string;
	outputKey?: string;
	config?: object;
};

type RunInput = Partial<typeof schema.agentGraphRuns.$inferInsert> & {
	documentIds?: string[];
	steps?: { nodeKey: string; stateDelta?: object; finished?: boolean }[];
};

// One organization with one member, and what a test needs to fill it.
async function seedOrganization(db: PGDB, role = "member") {
	const [user] = await db
		.insert(schema.users)
		.values({ name: "Results Test", email: `${randomUUID()}@example.test` })
		.returning();
	const [organization] = await db
		.insert(schema.organizations)
		.values({ name: "Results Org", slug: randomUUID() })
		.returning();
	await db.insert(schema.members).values({
		organizationId: organization.id,
		userId: user.id,
		role,
	});
	const [project] = await db
		.insert(schema.projects)
		.values({
			name: "Results Project",
			slug: randomUUID(),
			organizationId: organization.id,
		})
		.returning();
	const [session] = await db
		.insert(schema.sessions)
		.values({
			userId: user.id,
			token: randomUUID(),
			expiresAt: new Date(Date.now() + 60_000),
			activeOrganizationId: organization.id,
		})
		.returning();

	const sent: { id: string; data: Record<string, string> }[] = [];
	const app = (signedIn: boolean) => {
		const hono = new Hono<HonoServerContext>();
		hono.use("*", async (c, next) => {
			c.set("session", signedIn ? session : null);
			c.set("user", signedIn ? user : null);
			c.set("dbClient", db);
			c.set("s3Client", {
				presign: (key: string) => `https://storage.test/${key}`,
			} as unknown as HonoServerContext["Variables"]["s3Client"]);
			c.set("inngestClient", {
				send: async (events: typeof sent) => sent.push(...events),
			} as unknown as HonoServerContext["Variables"]["inngestClient"]);
			await next();
		});
		hono.route("/api", router);
		return hono;
	};
	const request = (query = "?list=read", signedIn = true) =>
		app(signedIn).request(`/api/dashboard/results${query}`);
	const list = async (query: string): Promise<ResultsResponse> => {
		const response = await request(query);
		expect(response.status).toBe(200);
		return resultsResponseSchema.parse(await response.json());
	};

	const firstStart = Date.now() - 24 * 60 * 60 * 1000;
	let minute = 0;
	return {
		organization,
		user,
		request,
		// The events that went to the agents.
		sent,
		async failing(): Promise<FailingWorkflow[]> {
			const response = await app(true).request(
				"/api/dashboard/failing-workflows",
			);
			expect(response.status).toBe(200);
			return failingWorkflowsResponseSchema.parse(await response.json())
				.workflows;
		},
		requestOverview: (query: string, signedIn = true) =>
			app(signedIn).request(`/api/dashboard/overview?${query}`),
		async overview(startOfToday: string): Promise<Overview> {
			const response = await app(true).request(
				`/api/dashboard/overview?startOfToday=${startOfToday}&needsLimit=5`,
			);
			expect(response.status).toBe(200);
			return overviewSchema.parse(await response.json());
		},
		runFailedAgain: (workflowId: string, count: unknown) =>
			app(true).request(
				`/api/dashboard/failing-workflows/${workflowId}/run-again`,
				{
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ count }),
				},
			),
		review: (
			runId: string,
			review: object | null = { verdict: "right" },
			signedIn = true,
		) =>
			app(signedIn).request(
				`/api/dashboard/runs/${runId}/review`,
				review
					? {
							method: "PUT",
							headers: { "content-type": "application/json" },
							body: JSON.stringify(review),
						}
					: { method: "DELETE" },
			),
		async agreements(query = ""): Promise<WorkflowAgreement[]> {
			const response = await app(true).request(
				`/api/dashboard/workflows/agreement${query}`,
			);
			expect(response.status).toBe(200);
			return workflowAgreementsResponseSchema.parse(await response.json())
				.agreements;
		},
		needsPerson: (query = "") => list(`?list=needs_person${query}`),
		read: (query = "") => list(`?list=read${query}`),
		requestRuns: (query: string) =>
			app(true).request(`/api/dashboard/runs?${query}`),
		async runs(query: string): Promise<RunsResponse> {
			const response = await app(true).request(`/api/dashboard/runs?${query}`);
			expect(response.status).toBe(200);
			return runsResponseSchema.parse(await response.json());
		},
		async addDocument(name: string = randomUUID(), fileName?: string) {
			const [document] = await db
				.insert(schema.documents)
				.values({
					bucket: "test",
					objectKey: `results/${randomUUID()}/${name}.png`,
					fileName,
					contentType: "image/png",
					eTag: randomUUID(),
					sizeBytes: 1,
					lastModifiedAt: new Date(),
					visibility: "org",
					organizationId: organization.id,
					projectId: project.id,
				})
				.returning();
			return document;
		},
		async addWorkflow(nodes: NodeInput[] = []) {
			const [workflow] = await db
				.insert(schema.agentGraphs)
				.values({
					name: "Results Workflow",
					entryNode: "start",
					organizationId: organization.id,
				})
				.returning();
			if (nodes.length > 0) {
				await db.insert(schema.agentGraphNodes).values(
					nodes.map((node) => ({
						config: {},
						...node,
						agentGraphId: workflow.id,
					})),
				);
			}
			return workflow.id;
		},
		// Each run starts one minute after the one before it.
		async addRun(
			agentGraphId: string,
			{ documentIds, steps = [], ...values }: RunInput = {},
		) {
			minute += 1;
			const startedAt = new Date(firstStart + minute * 60_000);
			const [run] = await db
				.insert(schema.agentGraphRuns)
				.values({
					agentGraphId,
					status: "completed",
					initialState: documentIds ? { scope: { documentIds } } : {},
					startedAt,
					...values,
				})
				.returning();
			if (steps.length > 0) {
				await db.insert(schema.agentGraphRunSteps).values(
					steps.map(({ nodeKey, stateDelta, finished = true }, index) => ({
						runId: run.id,
						nodeKey,
						stepOrder: index + 1,
						stateDelta,
						startedAt,
						finishedAt: finished ? startedAt : null,
					})),
				);
			}
			return run.id;
		},
	};
}

const decision = (questions: string[], outputKey = "check"): NodeInput => ({
	nodeKey: "check_load",
	nodeType: "decision",
	outputKey,
	config: { questions: questions.map((name) => ({ name })) },
});

const gate = (sourcePath: string): NodeInput => ({
	nodeKey: "route_check",
	nodeType: "condition",
	config: { source_key: "check", source_path: sourcePath },
});

const yes = (probability: number) => ({ type: "predicate", probability });

type Shown = Partial<ResultLine>;

const states: {
	name: string;
	nodes?: NodeInput[];
	run: RunInput;
	shown: Shown;
}[] = [
	{
		name: "a queued run is running",
		run: { status: "queued" },
		shown: { state: "running", answer: null, reason: null },
	},
	{
		name: "a run that works is running, also with an uncertain answer",
		run: { status: "running", finalState: { check: { secured: yes(0.5) } } },
		shown: { state: "running", answer: null, reason: null },
	},
	{
		name: "a failed run has the step that failed and a plain reason",
		run: {
			status: "failed",
			error:
				'error in node quality_review: supervisor node "quality_review": llm call failed: provider request failed (status=503)',
			steps: [
				{ nodeKey: "extract_ocr", stateDelta: { ocr_text: "a" } },
				{ nodeKey: "quality_review", stateDelta: { error: "x", state: null } },
			],
		},
		shown: {
			state: "failed",
			answer: null,
			failedNodeKey: "quality_review",
			reason: "The model provider did not answer at the quality review step",
		},
	},
	{
		name: "a failed run that was cut off stopped at the step that never ended",
		run: {
			status: "failed",
			error: "the agents stopped before the run finished",
			steps: [
				{ nodeKey: "extract_ocr", stateDelta: {} },
				{ nodeKey: "read_text", finished: false },
			],
		},
		shown: {
			state: "failed",
			failedNodeKey: "read_text",
			reason:
				"The service stopped before the run finished at the read text step",
		},
	},
	{
		name: "a sure decision is done",
		nodes: [decision(["prices_readable"])],
		run: { finalState: { check: { prices_readable: yes(0.97) } } },
		shown: {
			state: "done",
			answer: "Yes",
			question: "Prices readable",
			confidence: 0.97,
			reason: null,
		},
	},
	{
		name: "a sure no is done",
		nodes: [decision(["hazard"])],
		run: { finalState: { check: { hazard: yes(0.05) } } },
		shown: { state: "done", answer: "No", confidence: 0.95 },
	},
	{
		name: "exactly 80% sure is done",
		nodes: [decision(["hazard"])],
		run: { finalState: { check: { hazard: yes(0.8) } } },
		shown: { state: "done", confidence: 0.8 },
	},
	{
		name: "an uncertain decision needs review and is the line's answer",
		nodes: [decision(["sharp", "load_secured"])],
		run: {
			finalState: { check: { sharp: yes(0.99), load_secured: yes(0.58) } },
		},
		shown: {
			state: "needs_review",
			answer: "Yes",
			question: "Load secured",
			confidence: 0.58,
			reason: "Load secured? Not sure, 58%",
		},
	},
	{
		name: "an uncertain choice without a confidence uses its probability",
		nodes: [decision(["kind"])],
		run: {
			finalState: {
				check: {
					kind: {
						type: "choice",
						choice: "delivery_note",
						probabilities: { delivery_note: 0.6, invoice: 0.4 },
					},
				},
			},
		},
		shown: {
			state: "needs_review",
			answer: "Delivery note",
			confidence: 0.6,
			reason: "Kind? Not sure, 60%",
		},
	},
	{
		name: "a score is a number, and without a confidence it is not uncertain",
		nodes: [decision(["pallets"])],
		run: { finalState: { check: { pallets: { type: "score", score: 3 } } } },
		shown: {
			state: "done",
			answer: "3",
			question: "Pallets",
			confidence: null,
		},
	},
	{
		name: "a gate that stopped needs review",
		nodes: [decision(["sharp"]), gate("sharp.probability")],
		run: {
			finalState: {
				check: { sharp: yes(0.31) },
				"__condition_next:route_check": "END",
			},
		},
		shown: {
			state: "needs_review",
			answer: "No",
			question: "Sharp",
			confidence: 0.69,
			reason: "Sharp? No, 69% sure, so the run stopped at the route check step",
		},
	},
	{
		name: "a gate that let the run go on decided for itself",
		nodes: [decision(["sharp"]), gate("sharp.probability")],
		run: {
			finalState: {
				check: { sharp: yes(0.75) },
				"__condition_next:route_check": "extract_ocr",
			},
		},
		shown: { state: "done", answer: "Yes", confidence: 0.75, reason: null },
	},
	{
		name: "a gate does not vouch for an answer that it does not read",
		nodes: [decision(["sharp", "load_secured"]), gate("sharp.probability")],
		run: {
			finalState: {
				check: { sharp: yes(0.95), load_secured: yes(0.55) },
				"__condition_next:route_check": "extract_ocr",
			},
		},
		shown: { state: "needs_review", question: "Load secured" },
	},
	{
		name: "a worker's verdict can ask for a person",
		nodes: [
			{
				nodeKey: "inspect",
				nodeType: "supervisor",
				outputKey: "finding_summary",
			},
			{
				nodeKey: "condition_specialist",
				nodeType: "worker",
				config: { system_message: "Use manual_review_required when unclear." },
			},
		],
		run: {
			finalState: {
				finding_summary: JSON.stringify({
					finding_type: "manual_review_required",
					confidence: "low",
					manual_review_reason: "The seam is half in shadow.",
				}),
			},
		},
		shown: {
			state: "needs_review",
			answer: "Manual review required",
			question: "Finding",
			confidence: "low",
			reason: "The seam is half in shadow.",
		},
	},
	{
		name: "a structured list is counted",
		nodes: [
			{
				nodeKey: "extract",
				nodeType: "worker",
				outputKey: "shelf",
				config: { output_schema: { enum: ["needs_better_image"] } },
			},
		],
		run: {
			finalState: {
				shelf: '{"result_type":"observations","observations":[{},{},{}]}',
			},
		},
		shown: { state: "done", answer: "3", question: "Observations" },
	},
	{
		name: "a supervisor's route is the answer",
		nodes: [
			{
				nodeKey: "review",
				nodeType: "supervisor",
				outputKey: "summary",
				config: {
					members: ["billing_ocr_specialist", "operations_ocr_specialist"],
				},
			},
		],
		run: {
			finalState: { summary: "A long summary." },
			steps: [
				{ nodeKey: "review" },
				{ nodeKey: "billing_ocr_specialist" },
				{ nodeKey: "review" },
			],
		},
		shown: { state: "done", answer: "Billing", question: "Route" },
	},
	{
		name: "text that is not JSON is shown as it is",
		nodes: [{ nodeKey: "scene", nodeType: "worker", outputKey: "scene" }],
		run: { finalState: { scene: "{ not JSON" } },
		shown: { state: "done", answer: "{ not JSON", question: "Scene" },
	},
	{
		name: "a value of the wrong type breaks nothing",
		nodes: [
			decision(["kind"]),
			{ nodeKey: "write", nodeType: "worker", outputKey: "text" },
		],
		run: {
			finalState: {
				check: {
					kind: { type: "choice", choice: "a", confidence: "high" },
					sharp: { type: "predicate", probability: "much" },
				},
				// JSON, but not text that PostgreSQL can store as jsonb.
				text: '{"finding_type":"\\u0000"}',
			},
		},
		shown: { state: "done", answer: "A", question: "Kind", confidence: null },
	},
	{
		name: "a completed run without a final state is done without an answer",
		run: { finalState: null },
		shown: { state: "done", answer: null, question: null },
	},
];

describePostgres("dashboard results in PostgreSQL", () => {
	test.each(states)("$name", async ({ nodes, run, shown }) => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			await org.addRun(await org.addWorkflow(nodes), {
				documentIds: [(await org.addDocument()).id],
				...run,
			});

			const needsPerson = ["failed", "needs_review"].includes(
				shown.state ?? "",
			);
			const lists = [await org.needsPerson(), await org.read()];
			const [has, hasNot] = needsPerson ? lists : lists.reverse();

			expect(has?.results).toHaveLength(1);
			expect(has?.results[0]).toMatchObject({ ...shown, runCount: 1 });
			expect(has?.count).toBe(1);
			expect(hasNot).toEqual({ results: [], count: 0, nextCursor: null });
		});
	});

	// Follows the pages of one line each.
	async function walk(read: (query: string) => Promise<ResultsResponse>) {
		const seen: ResultLine[] = [];
		let cursor: string | null = null;
		do {
			const page: ResultsResponse = await read(
				`&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
			);
			seen.push(...page.results);
			cursor = page.nextCursor;
		} while (cursor && seen.length < 20);
		return seen;
	}

	test("each list has the latest first, and each line once over pages", async () => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			const workflow = await org.addWorkflow([decision(["secured"])]);
			const add = async (run: RunInput) =>
				org.addRun(workflow, {
					documentIds: [(await org.addDocument()).id],
					...run,
				});
			const failed = await add({ status: "failed", error: "x" });
			const oldDone = await add({});
			const unsure = await add({
				finalState: { check: { secured: yes(0.6) } },
			});
			const running = await add({ status: "running" });
			// Two that differ by less than a millisecond, and one with the same time.
			const at = new Date(Date.now() - 60_000).toISOString().replace("Z", "");
			const close = [await add({}), await add({}), await add({})];
			for (const [index, id] of close.entries()) {
				await db.execute(
					sql`UPDATE agent_graph_runs SET started_at = ${`${at}${index === 2 ? "001" : "000"}`}::timestamp WHERE id = ${id}`,
				);
			}

			const ids = (lines: ResultLine[]) => lines.map((line) => line.runId);
			expect(ids(await walk(org.needsPerson))).toEqual([unsure, failed]);
			expect(ids(await walk(org.read))).toEqual([
				...close.reverse(),
				running,
				oldDone,
			]);
			expect((await org.read("&limit=1")).count).toBe(5);
		});
	});

	test("equal failures are one line, over pages too", async () => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			const [first, second] = [
				await org.addWorkflow(),
				await org.addWorkflow(),
			];
			const fail = async (workflow: string, error: string, more = {}) =>
				org.addRun(workflow, {
					documentIds: [(await org.addDocument()).id],
					status: "failed",
					error,
					...more,
				});
			const refused = [
				await fail(first, "llm call failed (status=401) request 1"),
				await fail(first, "llm call failed (status=401) request 2"),
			];
			const timeout = await fail(first, "llm call failed (status=504)");
			const otherWorkflow = await fail(second, "llm call failed (status=401)");
			const otherStep = await fail(first, "llm call failed (status=401)", {
				steps: [{ nodeKey: "describe", stateDelta: { error: "x" } }],
			});
			refused.push(await fail(first, "llm call failed (status=401)"));

			const lines = await walk(org.needsPerson);
			expect(lines.map((line) => [line.runId, line.runCount])).toEqual([
				[refused[2], 3],
				[otherStep, 1],
				[otherWorkflow, 1],
				[timeout, 1],
			]);
			expect((await org.needsPerson("&limit=1")).count).toBe(4);

			// The list of runs shows exactly the runs of the line.
			const reason = encodeURIComponent(lines[0]?.reason ?? "");
			const query = `workflowId=${first}&reason=${reason}`;
			const { runs, nextCursor } = await org.runs(`${query}&limit=2`);
			const rest = await org.runs(`${query}&limit=2&cursor=${nextCursor}`);
			expect([...runs, ...rest.runs].map((run) => run.id)).toEqual(
				[...refused].reverse(),
			);
			expect(rest.nextCursor).toBeNull();
			expect((await org.runs(`${query}x`)).runs).toEqual([]);
		});
	});

	test("the runs of one workflow", async () => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			const other = await seedOrganization(db);
			const [first, second] = [
				await org.addWorkflow(),
				await org.addWorkflow(),
			];
			const older = await org.addRun(first);
			const newer = await org.addRun(first, { status: "failed", error: "x" });
			await org.addRun(second);

			const { runs } = await org.runs(`workflowId=${first}`);
			expect(runs.map((run) => run.id)).toEqual([newer, older]);
			expect((await org.runs(`workflowId=${first}&limit=1`)).runs).toHaveLength(
				1,
			);
			expect((await other.runs(`workflowId=${first}`)).runs).toEqual([]);
		});
	});

	test("two uncertain answers stay two lines", async () => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			const workflow = await org.addWorkflow([decision(["secured"])]);
			for (let index = 0; index < 2; index += 1) {
				await org.addRun(workflow, {
					documentIds: [(await org.addDocument()).id],
					finalState: { check: { secured: yes(0.6) } },
				});
			}
			expect((await org.needsPerson()).results).toHaveLength(2);
		});
	});

	test("after 14 days a run needs nobody, and stays in the list of runs", async () => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			const workflow = await org.addWorkflow();
			const daysAgo = (days: number) =>
				new Date(Date.now() - days * 24 * 60 * 60 * 1000);
			const add = async (days: number) =>
				org.addRun(workflow, {
					documentIds: [(await org.addDocument()).id],
					status: "failed",
					error: "x",
					startedAt: daysAgo(days),
				});
			const old = await add(14.01);
			const recent = await add(13.99);

			const { results, count } = await org.needsPerson();
			expect(results.map((line) => [line.runId, line.runCount])).toEqual([
				[recent, 1],
			]);
			expect(count).toBe(1);
			expect((await org.runs("")).runs.map((run) => run.id)).toEqual([
				recent,
				old,
			]);
		});
	});

	test("read starts at the given time", async () => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			const workflow = await org.addWorkflow();
			const add = async (startedAt: string) =>
				org.addRun(workflow, {
					documentIds: [(await org.addDocument()).id],
					startedAt: new Date(startedAt),
				});
			await add("2026-12-23T23:59:59.999Z");
			const first = await add("2026-12-24T00:00:00.000Z");

			const { results, count } = await org.read(
				"&since=2026-12-24T00:00:00.000Z",
			);
			expect(results.map((line) => line.runId)).toEqual([first]);
			expect(count).toBe(1);
		});
	});

	test("only the latest run of a workflow on a picture counts", async () => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			const workflow = await org.addWorkflow();
			const [first, second, third] = [
				await org.addDocument(),
				await org.addDocument(),
				await org.addDocument(),
			];
			const failed = (documentId: string) =>
				org.addRun(workflow, {
					status: "failed",
					error: "x",
					// An upload names its document in another place than a service run.
					initialState: { document_id: documentId },
				});
			await failed(first.id);
			const open = await failed(second.id);
			await org.addRun(workflow, { documentIds: [third.id] });
			const failedLater = await failed(third.id);
			const again = await org.addRun(workflow, { documentIds: [first.id] });

			const needsPerson = await org.needsPerson();
			expect(needsPerson.results).toMatchObject([
				{ runId: failedLater, runCount: 2 },
			]);
			const { runs } = await org.runs(
				`workflowId=${workflow}&reason=${encodeURIComponent(needsPerson.results[0]?.reason ?? "")}`,
			);
			expect(runs.map((run) => run.id)).toEqual([failedLater, open]);
			expect((await org.read()).results.map((line) => line.runId)).toEqual([
				again,
			]);
		});
	});

	test("a line has its picture, a name for it, and the number of documents", async () => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			const [named, random] = [
				await org.addDocument("dock-4-pallet"),
				await org.addDocument(),
			];
			const workflow = await org.addWorkflow();
			await org.addRun(workflow, { documentIds: [named.id, random.id] });
			await org.addRun(workflow, { documentIds: [random.id] });
			const [model] = await db
				.insert(schema.models)
				.values({ provider: "TEST", name: randomUUID(), type: "chat" })
				.returning();

			const before = (await org.read()).results;
			expect(before[1]).toMatchObject({
				document: {
					id: named.id,
					name: "dock-4-pallet.png",
					thumbnailUrl: `https://storage.test/${named.objectKey}`,
				},
				documentCount: 2,
			});
			expect(before[0]?.document?.name).toBeNull();

			await db.insert(schema.documentDescriptions).values({
				documentId: random.id,
				modelId: model.id,
				text: "A market stall in daylight.",
			});
			expect((await org.read()).results[0]?.document).toMatchObject({
				name: "A market stall in daylight.",
				description: "A market stall in daylight.",
			});
		});
	});

	test("a failure without a picture is shown, a read run without one is not", async () => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			const workflow = await org.addWorkflow();
			await org.addRun(workflow, { status: "failed", error: "x" });
			await org.addRun(workflow);
			await org.addRun(workflow, {
				initialState: { document_id: "not-an-id" },
			});

			expect((await org.needsPerson()).results).toMatchObject([
				{ document: null, documentCount: 0 },
			]);
			expect((await org.read()).count).toBe(0);
		});
	});

	test("the list of runs says what each run found, on which picture", async () => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			const foreign = await (await seedOrganization(db)).addDocument();
			const document = await org.addDocument("dock-4-pallet");
			const workflow = await org.addWorkflow([decision(["load_secured"])]);
			const run = (probability: number, documentId: string) =>
				org.addRun(workflow, {
					documentIds: [documentId],
					finalState: { check: { load_secured: yes(probability) } },
				});
			await run(0.97, document.id);
			await run(0.58, document.id);
			await run(0.97, foreign.id);
			await org.addRun(workflow, { status: "failed", error: "x" });

			const { runs } = await org.runs("");
			expect(runs).toMatchObject([
				{ state: "failed", answer: null, document: null, documentCount: 0 },
				{ state: "done", document: null },
				{
					state: "needs_review",
					answer: "Yes",
					reason: "Load secured? Not sure, 58%",
				},
				{
					state: "done",
					answer: "Yes",
					question: "Load secured",
					reason: null,
					document: { id: document.id, name: "dock-4-pallet.png" },
					documentCount: 1,
				},
			]);
			expect(runs[0]?.reason).toBeString();
		});
	});

	test("only the organization's own runs and documents", async () => {
		await withRollback(async (db) => {
			const [mine, other] = [
				await seedOrganization(db),
				await seedOrganization(db),
			];
			const foreignDocument = await other.addDocument();
			const foreignWorkflow = await other.addWorkflow();
			await other.addRun(foreignWorkflow, {
				status: "failed",
				error: "x",
				documentIds: [foreignDocument.id],
			});
			// A caller can write any document into the state of its own run.
			const workflow = await mine.addWorkflow();
			await mine.addRun(workflow, {
				initialState: { document_id: foreignDocument.id },
			});
			const run = await mine.addRun(workflow, {
				status: "failed",
				error: "x",
				initialState: { document_id: foreignDocument.id },
			});

			const { results } = await mine.needsPerson();
			expect(results).toMatchObject([{ runId: run, document: null }]);
			expect((await mine.read()).count).toBe(0);
			expect(
				(
					await mine.runs(
						`workflowId=${foreignWorkflow}&reason=${encodeURIComponent(results[0]?.reason ?? "")}`,
					)
				).runs,
			).toEqual([]);
		});
	});

	test("refuses a request without a session, a membership or a good query", async () => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			await org.addRun(await org.addWorkflow());

			expect((await org.request("?list=read", false)).status).toBe(401);
			for (const query of [
				"",
				"?list=all",
				"?list=read&since=yesterday",
				"?list=read&since=2026-02-31T00:00:00Z",
				"?list=read&cursor=not-a-cursor",
				`?list=read&cursor=${randomUUID()}`,
				`?list=read&cursor=2026-02-31T00:00:00Z_${randomUUID()}`,
				"?list=read&cursor=2026-12-24T00:00:00Z_x",
				"?list=read&limit=0",
				"?list=read&limit=101",
				"?list=read&limit=abc",
			]) {
				expect([query, (await org.request(query)).status]).toEqual([
					query,
					400,
				]);
			}

			await db
				.delete(schema.members)
				.where(eq(schema.members.userId, org.user.id));
			expect((await org.request()).status).toBe(403);
		});
	});
});

// What the runs of the satellite reviews had: a status, and nothing about whose key.
const REFUSED =
	'error in node review: worker node "review": error in node agent: provider request failed (status=401)';

const refusedBy = (provider: string, keySetting: string): RunInput => ({
	status: "failed",
	error: `${REFUSED}: the provider refused the key in ${keySetting}`,
	failureReason: "key_refused",
	failureProvider: provider,
	failureKeySetting: keySetting,
});

describePostgres("workflows that fail every time", () => {
	test("three failures in a row are told, with their start, reason and count", () =>
		withRollback(async (db) => {
			const organization = await seedOrganization(db);
			const workflow = await organization.addWorkflow();
			const documents = [
				await organization.addDocument(),
				await organization.addDocument(),
				await organization.addDocument(),
			];
			await organization.addRun(workflow);
			// Older than the 14 days of the list below the notice.
			const since = new Date("2026-01-05T06:00:00.000Z");
			await db
				.update(schema.agentGraphRuns)
				.set({ startedAt: new Date("2026-01-04T06:00:00.000Z") });
			for (const [index, document] of documents.entries()) {
				await organization.addRun(workflow, {
					status: "failed",
					error: REFUSED,
					documentIds: [document.id],
					startedAt: new Date(since.getTime() + index * 60_000),
				});
			}

			expect(await organization.failing()).toEqual([
				{
					workflowId: workflow,
					workflowName: "Results Workflow",
					isFailing: true,
					tryOneFirst: true,
					runCount: 3,
					latestRunId: expect.any(String),
					since: since.toISOString(),
					reason: "The model provider refused the key",
					advice: expect.stringContaining("key"),
					canRunAgainCount: 3,
				},
			]);
		}));

	test("a success ends the notice, and two failures or an archived workflow start none", () =>
		withRollback(async (db) => {
			const organization = await seedOrganization(db);
			const workflow = await organization.addWorkflow();
			const fail = () =>
				organization.addRun(workflow, { status: "failed", error: "x" });
			await fail();
			await fail();
			expect(await organization.failing()).toEqual([]);
			await fail();
			expect(await organization.failing()).toHaveLength(1);

			await organization.addRun(workflow);
			expect(await organization.failing()).toEqual([]);
			await fail();
			await fail();
			expect(await organization.failing()).toEqual([]);
			await fail();
			expect(await organization.failing()).toMatchObject([
				{ runCount: 3, advice: null, canRunAgainCount: 0 },
			]);

			await db
				.update(schema.agentGraphs)
				.set({ archivedAt: new Date() })
				.where(eq(schema.agentGraphs.id, workflow));
			expect(await organization.failing()).toEqual([]);
		}));

	test("a run that waits is no success", () =>
		withRollback(async (db) => {
			const organization = await seedOrganization(db);
			const workflow = await organization.addWorkflow();
			for (const status of ["failed", "failed", "failed", "queued"]) {
				await organization.addRun(workflow, { status, error: "x" });
			}
			expect(await organization.failing()).toMatchObject([{ runCount: 3 }]);
		}));

	test("a refused key is told at once, and each workflow has its own reason", () =>
		withRollback(async (db) => {
			const organization = await seedOrganization(db);
			const other = await seedOrganization(db);
			const review = await organization.addWorkflow();
			const segment = await organization.addWorkflow();
			await organization.addRun(review);
			await organization.addRun(review, refusedBy("OPENAI", "OPENAI_API_KEY"));
			for (let run = 0; run < 3; run += 1) {
				await organization.addRun(segment, {
					status: "failed",
					error:
						'tool node "find": tool returned error: replicate request failed status=402: Insufficient credit',
					failureReason: "no_credit",
					failureProvider: "REPLICATE",
					failureKeySetting: "REPLICATE_API_TOKEN",
				});
			}

			expect(await organization.failing()).toMatchObject([
				{
					workflowId: review,
					runCount: 1,
					reason: "OpenAI refused the key in OPENAI_API_KEY",
				},
				{
					workflowId: segment,
					runCount: 3,
					reason:
						"The Replicate account of REPLICATE_API_TOKEN has no credit left or reached its limit",
				},
			]);
			expect(await other.failing()).toEqual([]);
		}));

	test("the link of the notice shows its runs with the reason, and no others", () =>
		withRollback(async (db) => {
			const organization = await seedOrganization(db);
			const workflow = await organization.addWorkflow();
			const refused = refusedBy("GOOGLE", "GEMINI_API_KEY");
			await organization.addRun(workflow, refused);
			await organization.addRun(workflow);
			const failed = [
				await organization.addRun(workflow, refused),
				await organization.addRun(workflow, refused),
			];
			await organization.addRun(await organization.addWorkflow(), refused);

			const { runs } = await organization.runs(`failingWorkflow=${workflow}`);
			expect(runs.map((run) => run.id)).toEqual(failed.reverse());
			expect(runs[0]).toMatchObject({
				reason: "Google refused the key in GEMINI_API_KEY at the review step",
				advice: expect.stringContaining("Set a key that works"),
				error: refused.error,
			});
		}));

	test("the newest failed runs run again, each picture once", () =>
		withRollback(async (db) => {
			const organization = await seedOrganization(db, "admin");
			const other = await seedOrganization(db);
			const workflow = await organization.addWorkflow();
			const refused = refusedBy("OPENAI", "OPENAI_API_KEY");
			const pictures = [];
			for (let index = 0; index < 5; index += 1) {
				pictures.push((await organization.addDocument()).id);
			}
			const [twice = "", old = "", newest = "", again = "", pair = ""] =
				pictures;
			const foreign = (await other.addDocument()).id;
			const run = (documentIds: string[], values: RunInput = refused) =>
				organization.addRun(workflow, { documentIds, ...values });
			await run([twice]);
			await run([old]);
			const latest = await run([twice]);
			const newestRun = await run([newest]);
			// Not these: one that is being read again, one with two pictures, one of
			// another organization and one whose picture is gone.
			await run([again]);
			await run([again], { status: "queued" });
			await run([pair, newest]);
			await run([foreign]);
			await run([randomUUID()]);

			expect(await organization.failing()).toMatchObject([
				{ runCount: 8, canRunAgainCount: 3 },
			]);

			const first = await organization.runFailedAgain(workflow, 2);
			expect(await first.json()).toEqual({ queued: 2 });
			expect(organization.sent.map(({ data }) => data)).toEqual(
				[newest, twice].map((document_id) => ({
					document_id,
					organization_id: organization.organization.id,
					agent_graph_id: workflow,
				})),
			);

			// A second click before the runs start has the same event IDs, which
			// Inngest drops.
			await organization.runFailedAgain(workflow, 2);
			const ids = organization.sent.map(({ id }) => id);
			expect(ids.slice(0, 2)).toEqual([
				`run-again-${newestRun}`,
				`run-again-${latest}`,
			]);
			expect(ids.slice(2)).toEqual(ids.slice(0, 2));

			// Once they started, only the last picture is left.
			await run([newest], { status: "running" });
			await run([twice], { status: "queued" });
			const rest = await organization.runFailedAgain(workflow, 500);
			expect(await rest.json()).toEqual({ queued: 1 });
			expect(organization.sent.at(-1)?.data.document_id).toBe(old);
		}));

	test("one success ends the warning, and the rest can still run again", () =>
		withRollback(async (db) => {
			const organization = await seedOrganization(db, "owner");
			const workflow = await organization.addWorkflow();
			const refused = refusedBy("OPENAI", "OPENAI_API_KEY");
			const pictures: string[] = [];
			for (let index = 0; index < 4; index += 1) {
				pictures.push((await organization.addDocument()).id);
			}
			const [first = "", second = "", third = "", tried = ""] = pictures;
			const run = (id: string, values: RunInput = refused) =>
				organization.addRun(workflow, { documentIds: [id], ...values });
			for (const id of pictures) await run(id);
			expect(await organization.failing()).toMatchObject([
				{
					isFailing: true,
					tryOneFirst: true,
					runCount: 4,
					canRunAgainCount: 4,
				},
			]);

			await run(tried, {});
			expect(await organization.failing()).toMatchObject([
				{
					isFailing: false,
					tryOneFirst: false,
					runCount: 3,
					canRunAgainCount: 3,
					reason: "OpenAI refused the key in OPENAI_API_KEY",
				},
			]);
			const rest = await organization.runFailedAgain(workflow, 2);
			expect(await rest.json()).toEqual({ queued: 2 });
			expect(organization.sent.map(({ data }) => data.document_id)).toEqual([
				third,
				second,
			]);

			// A new failure warns about itself, and the button takes the old ones too.
			await run(third, {});
			await run(second);
			expect(await organization.failing()).toMatchObject([
				{ isFailing: true, runCount: 1, canRunAgainCount: 2 },
			]);

			await run(second, {});
			await run(first, {});
			expect(await organization.failing()).toEqual([]);
			const none = await organization.runFailedAgain(workflow, 500);
			expect(await none.json()).toEqual({ queued: 0 });
		}));

	test("only an owner or admin runs them again, in their own organization", () =>
		withRollback(async (db) => {
			const member = await seedOrganization(db);
			const owner = await seedOrganization(db, "owner");
			const workflow = await member.addWorkflow();
			expect((await member.runFailedAgain(workflow, 1)).status).toBe(403);
			expect((await owner.runFailedAgain(workflow, 1)).status).toBe(404);
			const own = await owner.addWorkflow();
			for (const count of [0, 501, 1.5, "3"]) {
				expect((await owner.runFailedAgain(own, count)).status).toBe(400);
			}
			expect([...member.sent, ...owner.sent]).toEqual([]);
		}));
});

describePostgres("a finished review in PostgreSQL", () => {
	const unsure: RunInput = {
		finalState: { check: { load_secured: yes(0.58) } },
	};

	test("looks right for the whole organization, until a newer run", () =>
		withRollback(async (db) => {
			const org = await seedOrganization(db);
			const { id } = await org.addDocument();
			const workflow = await org.addWorkflow([decision(["load_secured"])]);
			const runId = await org.addRun(workflow, {
				documentIds: [id],
				...unsure,
			});
			const other = await org.addRun(workflow, unsure);
			expect((await org.needsPerson()).count).toBe(2);
			expect((await org.read()).count).toBe(0);

			const response = await org.review(runId);
			expect(response.status).toBe(200);
			const { review } = await response.json();
			expect(review).toEqual({
				verdict: "right",
				note: null,
				correctAnswer: null,
				by: "Results Test",
				at: expect.any(String),
			});
			const left = await org.needsPerson();
			expect(left.count).toBe(1);
			expect(left.results.map((line) => line.runId)).toEqual([other]);
			// The state is what it was, and the picture counts as read.
			expect((await org.read()).results).toMatchObject([
				{ runId, state: "needs_review", review, answer: "Yes" },
			]);
			expect(
				(await org.runs("limit=5")).runs.find((run) => run.id === runId),
			).toMatchObject({ state: "needs_review", review });

			// A second person changes nothing, and no page hears of it.
			expect((await (await org.review(runId)).json()).review).toEqual(review);
			expect(published).toMatchObject([
				{
					channel: `dashboard:org:${org.organization.id}:events`,
					reason: "run-reviewed",
					runId,
					workflowId: workflow,
					documentId: id,
				},
			]);

			const newer = await org.addRun(workflow, {
				documentIds: [id],
				...unsure,
			});
			expect(
				(await org.needsPerson()).results.map((line) => line.runId),
			).toEqual([newer, other]);
		}));

	test("can be taken back", () =>
		withRollback(async (db) => {
			const org = await seedOrganization(db);
			const workflow = await org.addWorkflow([decision(["load_secured"])]);
			const runId = await org.addRun(workflow, unsure);
			await org.review(runId);
			for (let time = 0; time < 2; time += 1) {
				const response = await org.review(runId, null);
				expect(await response.json()).toEqual({ review: null });
			}
			expect((await org.needsPerson()).results).toMatchObject([
				{ runId, review: null },
			]);
			expect(published.map(({ reason }) => reason)).toEqual([
				"run-reviewed",
				"run-review-undone",
			]);
		}));

	test("stays when the account of the person is gone", () =>
		withRollback(async (db) => {
			const org = await seedOrganization(db);
			const workflow = await org.addWorkflow([decision(["load_secured"])]);
			const runId = await org.addRun(workflow, unsure);
			const [left] = await db
				.insert(schema.users)
				.values({ name: "Left", email: `${randomUUID()}@example.test` })
				.returning();
			await db
				.insert(schema.agentGraphRunReviews)
				.values({ runId, userId: left.id });
			await db.delete(schema.users).where(eq(schema.users.id, left.id));
			expect((await org.needsPerson()).count).toBe(0);
			expect((await org.runs("limit=1")).runs[0]?.review?.by).toBeNull();
		}));

	test("another organization can neither see nor change it", () =>
		withRollback(async (db) => {
			const org = await seedOrganization(db);
			const second = await seedOrganization(db);
			const { id } = await org.addDocument("a", "shelf 12.jpg");
			const workflow = await org.addWorkflow([decision(["load_secured"])]);
			const runId = await org.addRun(workflow, {
				documentIds: [id],
				...unsure,
			});
			expect((await second.review(runId)).status).toBe(404);
			expect((await org.needsPerson()).count).toBe(1);

			await org.review(runId);
			published.length = 0;
			expect((await second.review(runId, null)).status).toBe(404);
			expect(published).toEqual([]);
			expect((await org.needsPerson()).count).toBe(0);
			expect((await org.read()).results[0]?.document?.name).toBe(
				"shelf 12.jpg",
			);
			expect((await second.needsPerson()).results).toEqual([]);
			expect((await second.read()).results).toEqual([]);
			expect((await second.runs("limit=5")).runs).toEqual([]);
		}));

	test("only for a run that finished, and with a session", () =>
		withRollback(async (db) => {
			const org = await seedOrganization(db);
			const workflow = await org.addWorkflow([decision(["load_secured"])]);
			const failed = await org.addRun(workflow, { status: "failed" });
			const running = await org.addRun(workflow, { status: "running" });
			for (const runId of [failed, running]) {
				expect((await org.review(runId)).status).toBe(409);
			}
			expect((await org.review(randomUUID())).status).toBe(404);
			expect((await org.review("no-id")).status).toBe(400);
			expect((await org.review(failed, undefined, false)).status).toBe(401);
			expect(await db.select().from(schema.agentGraphRunReviews)).toEqual([]);
		}));

	test("says wrong, with a note and the right answer, also when the run was sure", () =>
		withRollback(async (db) => {
			const org = await seedOrganization(db);
			const { id } = await org.addDocument();
			const workflow = await org.addWorkflow([decision(["load_secured"])]);
			const runId = await org.addRun(workflow, {
				documentIds: [id],
				finalState: { check: { load_secured: yes(0.97) } },
				graphSnapshot: {
					nodes: [
						{
							node: { node_key: "check_load" },
							model: { provider: "OPENAI", name: "gpt-6-luna" },
						},
					],
				},
				graphSnapshotHash: "a".repeat(64),
			});
			const wrong = {
				verdict: "wrong",
				note: "  One strap is open. ",
				correctAnswer: "No",
			};
			const response = await org.review(runId, wrong);
			expect(response.status).toBe(200);
			const said = {
				verdict: "wrong",
				note: "One strap is open.",
				correctAnswer: "No",
				by: "Results Test",
			};
			expect((await response.json()).review).toMatchObject(said);
			expect((await org.read()).results).toMatchObject([
				{ runId, state: "done", answer: "Yes", review: said },
			]);
			// What was judged stays with it, whatever becomes of the workflow.
			expect(await db.select().from(schema.agentGraphRunReviews)).toMatchObject(
				[
					{
						answer: "Yes",
						question: "Load secured",
						nodeKey: "check_load",
						modelProvider: "OPENAI",
						modelName: "gpt-6-luna",
					},
				],
			);

			// The same again changes nothing. Another opinion is not lost silently.
			expect((await org.review(runId, wrong)).status).toBe(200);
			expect((await org.review(runId)).status).toBe(409);
			expect(
				(await org.review(runId, { ...wrong, note: "Too dark" })).status,
			).toBe(409);
			expect(published.map(({ reason }) => reason)).toEqual(["run-reviewed"]);
		}));

	test("wrong ends the review of a run that needs one", () =>
		withRollback(async (db) => {
			const org = await seedOrganization(db);
			const workflow = await org.addWorkflow([decision(["load_secured"])]);
			const runId = await org.addRun(workflow, unsure);
			await org.review(runId, { verdict: "wrong" });
			expect((await org.needsPerson()).count).toBe(0);
		}));

	test("a review that was taken back keeps its row, and the next one stands", () =>
		withRollback(async (db) => {
			const org = await seedOrganization(db);
			const workflow = await org.addWorkflow([decision(["load_secured"])]);
			const runId = await org.addRun(workflow, unsure);
			await org.review(runId);
			await org.review(runId, null);
			await org.review(runId, { verdict: "wrong", correctAnswer: "No" });
			expect(
				await db
					.select()
					.from(schema.agentGraphRunReviews)
					.orderBy(schema.agentGraphRunReviews.id),
			).toMatchObject([
				{
					verdict: "right",
					undoneAt: expect.any(Date),
					undoneByUserId: org.user.id,
				},
				{ verdict: "wrong", undoneAt: null, undoneByUserId: null },
			]);
			expect((await org.runs("limit=5")).runs).toMatchObject([
				{ id: runId, review: { verdict: "wrong", correctAnswer: "No" } },
			]);
		}));

	test("a review that is taken back during another one says to try again", () =>
		withRollback(async (db) => {
			const { reviewRun } = await import("@/lib/run-results/review-run");
			const org = await seedOrganization(db);
			const runId = await org.addRun(await org.addWorkflow());
			await org.review(runId, { verdict: "wrong" });
			// Whatever the code asks after its refused insert comes after the undo.
			let inserted = false;
			const racing = new Proxy(db, {
				get(target, name) {
					const value = Reflect.get(target, name);
					if (typeof value !== "function") return value;
					if (inserted) {
						return async (...args: unknown[]) => {
							await org.review(runId, null);
							return value.apply(target, args);
						};
					}
					inserted = name === "insert";
					return value.bind(target);
				},
			});
			const right = {
				organizationId: org.organization.id,
				runId,
				userId: org.user.id,
				review: { verdict: "right" as const },
			};
			expect(await reviewRun(racing, right)).toEqual({
				status: "refused",
				code: 409,
				message: "The review of this run was just taken back. Try again.",
			});
			expect(await reviewRun(db, right)).toMatchObject({
				status: "ok",
				review: { verdict: "right" },
			});
		}));

	test("refuses a review that it cannot read", () =>
		withRollback(async (db) => {
			const org = await seedOrganization(db);
			const workflow = await org.addWorkflow();
			const runId = await org.addRun(workflow);
			for (const [review, message] of [
				[{}, "verdict must be right or wrong"],
				[{ verdict: "maybe" }, "verdict must be right or wrong"],
				[
					{ verdict: "wrong", note: "a".repeat(501) },
					"note must be 500 characters or fewer",
				],
				[
					{ verdict: "wrong", correctAnswer: "a".repeat(201) },
					"correctAnswer must be 200 characters or fewer",
				],
				[
					{ verdict: "wrong", correctAnswer: "No" },
					"This run has no answer. Say in the note what is wrong.",
				],
			] as const) {
				const response = await org.review(runId, review);
				expect(response.status).toBe(400);
				expect(await response.json()).toEqual({ message });
			}
			expect((await org.review(runId, { verdict: "wrong" })).status).toBe(200);
		}));
});

describePostgres("how often people agreed", () => {
	const answered = { finalState: { check: { load_secured: yes(0.9) } } };

	test("for each version, step and model, without what was taken back", () =>
		withRollback(async (db) => {
			const org = await seedOrganization(db);
			const second = await seedOrganization(db);
			const workflow = await org.addWorkflow([decision(["load_secured"])]);
			const ranWith = (version: string, name: string) => ({
				...answered,
				graphSnapshotHash: version,
				graphSnapshot: {
					nodes: [
						{
							node: { node_key: "check_load" },
							model: { provider: "OPENAI", name },
						},
					],
				},
			});
			const add = async (run: RunInput, review: object | null) => {
				const runId = await org.addRun(workflow, run);
				if (review) {
					expect((await org.review(runId, review)).status).toBe(200);
				}
				return runId;
			};
			const [right, wrong] = [{ verdict: "right" }, { verdict: "wrong" }];

			// From before the version was stored. The step kept its model.
			for (const key of ["__model:check_load", "__decision:check_load"]) {
				await add(
					{
						...answered,
						steps: [
							{
								nodeKey: "check_load",
								stateDelta: { [key]: { provider: "OPENROUTER", model: "x/y" } },
							},
						],
					},
					right,
				);
			}
			const firstOfOld = await add(ranWith("old", "luna"), null);
			await add(ranWith("old", "luna"), wrong);
			await add(ranWith("new", "terra"), right);
			await add(ranWith("new", "terra"), right);
			await add(ranWith("new", "terra"), wrong);
			await org.review(await add(ranWith("new", "terra"), wrong), null);

			const step = "Check load";
			const agreements = await org.agreements();
			expect(agreements).toMatchObject([
				{ version: "new", step, model: "OPENAI / terra", right: 2, wrong: 1 },
				{ version: "old", step, model: "OPENAI / luna", right: 0, wrong: 1 },
				{ version: null, step, model: "OPENROUTER / x/y", right: 2, wrong: 0 },
			]);
			expect(agreements[0]?.workflowId).toBe(workflow);
			const [run] = await db
				.select()
				.from(schema.agentGraphRuns)
				.where(eq(schema.agentGraphRuns.id, firstOfOld));
			expect(agreements[1]?.versionSince).toBe(run.startedAt.toISOString());

			expect(await second.agreements()).toEqual([]);
		}));
});

describePostgres("the overview in one answer", () => {
	const longAgo = "2020-01-01T00:00:00.000Z";
	const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString();

	test("has what the lists of its parts have", () =>
		withRollback(async (db) => {
			const org = await seedOrganization(db);
			const workflow = await org.addWorkflow();
			const { id } = await org.addDocument();
			const other = await org.addDocument();
			await org.addRun(workflow, { documentIds: [id] });
			await org.addRun(workflow, {
				documentIds: [other.id],
				status: "failed",
				error: "no answer",
			});
			const overview = await org.overview(longAgo);
			expect(overview).toEqual({
				failing: await org.failing(),
				needsPerson: await org.needsPerson(),
				read: await org.read(),
				isReadToday: true,
				hasPictures: true,
			});
			expect(overview.needsPerson.count).toBe(1);
			expect(overview.read.count).toBe(1);

			// A quiet day shows what was read last.
			expect(await org.overview(tomorrow())).toEqual({
				...overview,
				isReadToday: false,
			});
		}));

	test("tells an organization without pictures from one with unread ones", () =>
		withRollback(async (db) => {
			const org = await seedOrganization(db);
			const second = await seedOrganization(db);
			await second.addDocument();
			expect((await org.overview(longAgo)).hasPictures).toBe(false);
			expect((await second.overview(longAgo)).hasPictures).toBe(true);
		}));

	test("the overview and the runs of an organization that is not the active one are refused", () =>
		withRollback(async (db) => {
			const org = await seedOrganization(db);
			const other = await seedOrganization(db);
			for (const [{ organization }, status] of [
				[org, 200],
				[other, 409],
			] as const) {
				const shown = `organizationId=${organization.id}`;
				const overview = await org.requestOverview(
					`startOfToday=${longAgo}&${shown}`,
				);
				expect(overview.status).toBe(status);
				expect((await org.requestRuns(shown)).status).toBe(status);
			}
		}));

	test("needs a session and a valid start of the day", () =>
		withRollback(async (db) => {
			const org = await seedOrganization(db);
			const day = `startOfToday=${longAgo}`;
			expect((await org.requestOverview(day, false)).status).toBe(401);
			expect((await org.requestOverview("")).status).toBe(400);
			expect((await org.requestOverview(`${day}&needsLimit=0`)).status).toBe(
				400,
			);
		}));
});
