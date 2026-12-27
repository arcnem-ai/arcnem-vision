import type {
	FailingWorkflow,
	ResultLine,
	ResultsResponse,
} from "@arcnem-vision/shared";

export type { ResultLine };

export type Overview = {
	/** The workflows that fail every time. */
	failing: FailingWorkflow[];
	needsPerson: ResultsResponse;
	read: ResultsResponse;
	/** False when nothing was read today: `read` then has the latest before it. */
	isReadToday: boolean;
	hasPictures: boolean;
};
