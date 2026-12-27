import { expect, test } from "bun:test";
import { listReaders } from "./readers";

type Input = Parameters<typeof listReaders>[0];
const item = (id: string, archivedAt: string | null = null) => ({
	id,
	name: id,
	description: null,
	archivedAt,
});
const list = (workflows: unknown[], workflowTemplates: unknown[]) =>
	listReaders({ workflows, workflowTemplates } as Input).map(
		({ kind, id }) => `${kind} ${id}`,
	);

test("templates read pictures only while there is no workflow", () => {
	expect(list([], [item("a"), item("b", "2026-12-01")])).toEqual([
		"template a",
	]);
	expect(list([item("own")], [item("a")])).toEqual(["workflow own"]);
	expect(list([item("old", "2026-12-01")], [item("a")])).toEqual([
		"template a",
	]);
});
