import { expect, test } from "bun:test";
import journal from "./migrations/meta/_journal.json";

// Drizzle applies only migrations that are newer than the last applied one, and
// skips an older one without an error. An empty database does not show that.
test("each migration is newer than the one before it", () => {
	const outOfOrder = journal.entries.filter(
		(entry, index) => entry.when <= (journal.entries[index - 1]?.when ?? 0),
	);
	expect(outOfOrder.map((entry) => entry.tag)).toEqual([]);
});
