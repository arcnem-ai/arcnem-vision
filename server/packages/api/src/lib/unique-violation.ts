// Whether the database refused a row because another one has the same values in
// this unique index. Drizzle may wrap the driver error, so check its cause too.
export function isUniqueViolation(error: unknown, constraint: string): boolean {
	for (let current = error; current; ) {
		const candidate = current as { code?: string; constraint?: string };
		if (candidate.code === "23505" && candidate.constraint === constraint)
			return true;
		current = (current as { cause?: unknown }).cause;
	}
	return false;
}
