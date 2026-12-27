import { expect, test } from "bun:test";
import { canAddModels } from "./organization-roles";

test("only an owner or admin may add a model", () => {
	for (const role of ["owner", "admin", "member,admin"])
		expect(canAddModels(role)).toBe(true);
	for (const role of ["member", "administrator", "", null, undefined])
		expect(canAddModels(role)).toBe(false);
});
