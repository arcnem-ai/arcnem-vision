import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

// The server functions read this setting when they load. Nothing calls it.
process.env.API_URL ??= "http://api.invalid";
const { RunStepsView } = await import("./run-steps-detail");

test("a run that failed before its first step shows its whole error", () => {
	// Longer than the 100 characters that the list of runs shows.
	const error =
		'the workflow cannot be built: failed to build node "quality_gate": model GOOGLE/gemini-decision-2: GEMINI_API_KEY not set';
	const markup = renderToStaticMarkup(
		<RunStepsView
			data={{ steps: [], initialState: null, finalState: null, error }}
		/>,
	);
	expect(markup).toContain("GEMINI_API_KEY not set");
	expect(markup).toContain("No steps recorded for this run.");
});
