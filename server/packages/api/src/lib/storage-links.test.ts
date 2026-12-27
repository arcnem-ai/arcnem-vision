import { expect, test } from "bun:test";
import { withoutSignatures } from "./storage-links";

test("withoutSignatures keeps the object of a signed link and leaves other text", () => {
	const object = "https://storage.example.com/bucket/a.png";
	const signed = `${object}?X-Amz-Credential=id&X-Amz-Signature=secret`;
	const state = (link: string) => ({
		temp_url: link,
		nested: [{ note: `see "${link}" now` }],
		other: "https://example.com/pay?id=1&x=2",
		count: 2,
	});
	expect(withoutSignatures(state(signed))).toEqual(state(object));
});
