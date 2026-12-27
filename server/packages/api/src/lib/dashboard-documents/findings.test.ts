import { describe, expect, test } from "bun:test";
import recorded from "../../../../../../models/mcp/inference/testdata/findings.json";
import { readStoredFindings } from "./findings";

describe("readStoredFindings", () => {
	// models/mcp/inference/findings_test.go writes the file from recorded answers.
	test("reads what the MCP service stores for every model", () => {
		for (const [model, stored] of Object.entries(recorded)) {
			const findings = readStoredFindings(stored);
			expect(findings, model).toHaveLength(stored.length);
			expect(findings).toEqual(stored as never);
		}
	});

	test("a result without places has no findings", () => {
		expect(readStoredFindings(null)).toBeNull();
		expect(readStoredFindings([{ label: "car" }])).toBeNull();
		expect(readStoredFindings([])).toEqual([]);
	});
});
