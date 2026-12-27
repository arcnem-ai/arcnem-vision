import { describe, expect, test } from "bun:test";
import { buildDashboardDocumentSearchScope } from "./search";

describe("buildDashboardDocumentSearchScope", () => {
	test("includes project filters in MCP scope", () => {
		expect(
			buildDashboardDocumentSearchScope({
				projectId: "project-1",
			}),
		).toEqual({
			project_ids: ["project-1"],
		});
	});

	test("includes api key filters in MCP scope", () => {
		expect(
			buildDashboardDocumentSearchScope({
				apiKeyId: "key-1",
			}),
		).toEqual({
			api_key_ids: ["key-1"],
		});
	});

	test("includes dashboard-upload filtering in MCP scope", () => {
		expect(
			buildDashboardDocumentSearchScope({
				projectId: "project-1",
				dashboardUploadsOnly: true,
			}),
		).toEqual({
			project_ids: ["project-1"],
			dashboard_uploads_only: true,
		});
	});
});
