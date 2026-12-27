import { z } from "zod";

// An id that a caller sends. The database refuses text that is not a UUID, so
// this answers first and names the field. It accepts every UUID version, as the
// database does.
export function idInput(name: string) {
	return z.guid(`${name} must be a valid ID`);
}
