import { expect, test } from "bun:test";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "./schema";

type BtreeIndex = { name: string; unique: boolean; columns: string[] };

const columnNames = (columns: unknown[]) =>
	columns.map((column) => (column as { name?: string }).name ?? "expression");

// Unfiltered btree indexes, with those that Postgres makes for constraints.
function btreeIndexes(table: PgTable): BtreeIndex[] {
	const config = getTableConfig(table);
	return [
		...config.indexes
			.filter(({ config: index }) => index.method === "btree" && !index.where)
			.map(({ config: index }) => ({
				name: index.name ?? "unnamed",
				unique: index.unique,
				columns: columnNames(index.columns),
			})),
		...config.uniqueConstraints.map((constraint) => ({
			name: constraint.getName() ?? "unnamed",
			unique: true,
			columns: columnNames(constraint.columns),
		})),
		...config.columns
			.filter((column) => column.isUnique || column.primary)
			.map((column) => ({
				name: `${column.name} constraint`,
				unique: true,
				columns: [column.name],
			})),
	];
}

// Postgres can use an index for its leading columns, so a second index on them
// only costs writes and storage. A unique index is a rule, and is redundant only
// next to another unique one on the same columns.
test("no index repeats another one", () => {
	const redundant = Object.values(schema)
		.filter((value) => is(value, PgTable))
		.flatMap((table) => {
			const indexes = btreeIndexes(table);
			return indexes.flatMap((index, position) => {
				const other = indexes.find(
					(candidate, candidatePosition) =>
						candidatePosition !== position &&
						index.columns.every((name, i) => candidate.columns[i] === name) &&
						(!index.unique ||
							(candidate.unique &&
								candidate.columns.length === index.columns.length)),
				);
				return other ? [`${index.name} repeats ${other.name}`] : [];
			});
		});
	expect(redundant).toEqual([]);
});
