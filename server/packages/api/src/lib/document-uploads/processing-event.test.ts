import { describe, expect, test } from "bun:test";
import { buildDocumentProcessUploadEventData } from "./processing-event";

describe("buildDocumentProcessUploadEventData", () => {
	test("carries the organization of the document", () => {
		expect(
			buildDocumentProcessUploadEventData({
				documentId: "doc-1",
				organizationId: "org-1",
				agentGraphId: "graph-1",
			}),
		).toEqual({
			document_id: "doc-1",
			organization_id: "org-1",
			agent_graph_id: "graph-1",
		});
	});

	test("omits an absent workflow", () => {
		expect(
			buildDocumentProcessUploadEventData({
				documentId: "doc-1",
				organizationId: "org-1",
				agentGraphId: null,
			}),
		).toEqual({ document_id: "doc-1", organization_id: "org-1" });
	});
});
