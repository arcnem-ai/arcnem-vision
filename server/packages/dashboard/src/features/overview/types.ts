import type { ResultLine, ResultsResponse } from "@arcnem-vision/shared";

export type { ResultLine };

export type Overview = {
	needsPerson: ResultsResponse;
	read: ResultsResponse;
	/** False when nothing was read today: `read` then has the latest before it. */
	isReadToday: boolean;
	hasPictures: boolean;
};
