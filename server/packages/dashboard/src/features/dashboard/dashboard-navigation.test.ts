import { describe, expect, test } from "bun:test";
import {
	parseDashboardSearch,
	parsePicturesSearch,
	sectionOfOldLink,
} from "./dashboard-navigation";

describe("parseDashboardSearch", () => {
	test("keeps the address short while archived items are hidden", () => {
		expect(parseDashboardSearch({})).toEqual({});
		expect(parseDashboardSearch({ showArchived: false })).toEqual({});
		expect(parseDashboardSearch({ showArchived: "no" })).toEqual({});
	});

	test("shows archived items for true as a value and as text", () => {
		expect(parseDashboardSearch({ showArchived: true })).toEqual({
			showArchived: true,
		});
		expect(parseDashboardSearch({ showArchived: "true" })).toEqual({
			showArchived: true,
		});
	});
});

describe("parsePicturesSearch", () => {
	test("reads a search, also one that looks like a number or a boolean", () => {
		expect(parsePicturesSearch({ q: " red bike " })).toEqual({ q: "red bike" });
		expect(parsePicturesSearch({ q: 42 })).toEqual({ q: "42" });
		expect(parsePicturesSearch({ q: true })).toEqual({ q: "true" });
	});

	test("drops an empty search and other values", () => {
		expect(parsePicturesSearch({ q: "  " })).toEqual({});
		expect(parsePicturesSearch({ q: ["a"] })).toEqual({});
		expect(parsePicturesSearch({})).toEqual({});
	});
});

describe("sectionOfOldLink", () => {
	test("finds the section of each old tab", () => {
		expect(sectionOfOldLink({ tab: "project-view" })).toBe("/keys");
		expect(sectionOfOldLink({ tab: "workflow-view" })).toBe("/workflows");
		expect(sectionOfOldLink({ tab: "documents-view" })).toBe("/pictures");
		expect(sectionOfOldLink({ tab: "runs-view" })).toBe("/runs");
	});

	test("leaves every other address alone", () => {
		expect(sectionOfOldLink({})).toBeNull();
		expect(sectionOfOldLink({ tab: "settings-view" })).toBeNull();
		expect(sectionOfOldLink({ tab: "toString" })).toBeNull();
		expect(sectionOfOldLink(undefined)).toBeNull();
	});
});
