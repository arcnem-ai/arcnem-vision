import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type {
	OCRResultItem,
	SegmentedResultItem,
} from "@/features/documents/types";
import { ModelResults } from "./picture-details";

test("the cards write a date as the rest of the page does", () => {
	const ocr = {
		ocrResultId: "ocr-1",
		text: "SAFETY FIRST",
		modelLabel: "Reader",
		avgConfidence: null,
		ocrCreatedAt: "2026-12-23T12:00:00",
	} as OCRResultItem;
	const segmentation = {
		segmentationId: "segmentation-1",
		modelLabel: "Finder",
		prompt: null,
		segmentationCreatedAt: "2026-11-09T12:00:00",
		document: { id: "a", thumbnailUrl: "a.png", description: null },
	} as unknown as SegmentedResultItem;
	const cards = renderToStaticMarkup(
		<ModelResults
			ocrResults={[ocr]}
			ocrError={null}
			segmentedResults={[segmentation]}
			segmentedError={null}
		/>,
	);
	expect(cards).toContain(">23 Dec<");
	expect(cards).toContain(">9 Nov<");
});
