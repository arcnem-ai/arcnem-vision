import { z } from "zod";

// An id that a caller sends. The database refuses text that is not a UUID, so
// this answers first and names the field. It accepts every UUID version, as the
// database does, and gives it back in lower case, as the database does, so it can
// be compared with a stored one.
export function idInput(name: string) {
	return z.guid(`${name} must be a valid ID`).toLowerCase();
}
