import type { WorkflowDraft, WorkflowNodeConfig } from "@arcnem-vision/shared";
import {
	type CatalogIds,
	deepseekOCRVersion,
	dotsOCRVersion,
	langSegmentAnythingVersion,
	semanticSegmentAnythingVersion,
} from "./catalog";

// The one definition of every example workflow. The local seed creates all of
// them; the bootstrap adds the ones that are missing, and never changes an
// existing one.

type WorkflowDefinition = {
	name: string;
	description: string;
	entryNode: string;
	nodes: Array<{
		nodeKey: string;
		nodeType: string;
		x: number;
		y: number;
		inputKey?: string;
		outputKey?: string;
		// Keys of CATALOG_MODELS and CATALOG_TOOLS; each database has its own IDs.
		model?: keyof CatalogIds["models"];
		tool?: keyof CatalogIds["tools"];
		config: WorkflowNodeConfig;
	}>;
	edges: Array<{ fromNode: string; toNode: string }>;
};

export const imageQualityGateQuestions = [
	{
		name: "sharp",
		type: "predicate",
		instructions:
			"The image is in focus and its text or main subject is sharp enough to read.",
	},
];

const define = <Key extends string>(
	definitions: Record<Key, WorkflowDefinition>,
) => definitions;

// A supervisor needs no edges to its members or to END: the agents wire them.
export const WORKFLOW_DEFINITIONS = define({
	documentProcessingPipeline: {
		name: "Document Processing Pipeline",
		description:
			"Describes a document image, saves the description, embeds both, and finds similar items.",
		entryNode: "describe",
		nodes: [
			{
				nodeKey: "describe",
				nodeType: "worker",
				x: 80,
				y: 140,
				inputKey: "temp_url",
				outputKey: "description",
				config: {
					system_message:
						"You are a document analysis assistant. Given an image URL of a document, return one concise plain-text paragraph describing key contents, layout, and any visible text. Keep the output to 50 words max (about 320 characters), and do not include markdown, bullet points, or URLs.",
					max_iterations: 3,
					input_mode: "image_url",
					input_prompt:
						"Describe this document image in one concise paragraph (max 50 words). Focus on layout, key text, and visual elements.",
				},
				model: "gpt41Mini",
			},
			{
				nodeKey: "save_description",
				nodeType: "tool",
				x: 320,
				y: 140,
				tool: "createDocDesc",
				config: {
					input_mapping: {
						text: "description",
						model_provider: "_const:OPENAI",
						model_name: "_const:gpt-4.1-mini",
						model_version: "_const:",
					},
					output_mapping: {
						description_id: "document_description_id",
					},
				},
			},
			{
				nodeKey: "embed_document",
				nodeType: "tool",
				x: 560,
				y: 140,
				tool: "createDocEmb",
				config: {},
			},
			{
				nodeKey: "embed_description",
				nodeType: "tool",
				x: 800,
				y: 140,
				tool: "createDescEmb",
				config: {
					input_mapping: {
						text: "description",
						document_description_id: "document_description_id",
					},
				},
			},
			{
				nodeKey: "find_similar_docs",
				nodeType: "tool",
				x: 1040,
				y: 80,
				tool: "findSimilarDocs",
				config: {},
			},
			{
				nodeKey: "find_similar_descs",
				nodeType: "tool",
				x: 1040,
				y: 220,
				tool: "findSimilarDescs",
				config: {},
			},
		],
		edges: [
			{ fromNode: "describe", toNode: "save_description" },
			{ fromNode: "save_description", toNode: "embed_document" },
			{ fromNode: "embed_document", toNode: "embed_description" },
			{ fromNode: "embed_description", toNode: "find_similar_docs" },
			{ fromNode: "find_similar_docs", toNode: "find_similar_descs" },
			{ fromNode: "find_similar_descs", toNode: "END" },
		],
	},
	imageQualityReview: {
		name: "Image Quality Review",
		description:
			"Routes an uploaded image to either a good-quality reviewer or a bad-quality reviewer, then returns a detailed justification.",
		entryNode: "quality_review_supervisor",
		nodes: [
			{
				nodeKey: "image_quality_good_worker",
				nodeType: "worker",
				x: 620,
				y: 60,
				config: {
					system_message:
						"You are the GOOD image-quality specialist. Use this route only when the image quality is acceptable for downstream document analysis. Given an image URL, explain in detail why the image is good enough. Cover sharpness/focus, exposure and contrast, framing/cropping, legibility of text, noise/compression artifacts, and whether the full document content appears captured. Mention minor flaws if present, but keep the final judgment clearly positive. End with a one-line verdict that starts with 'Verdict: GOOD'.",
					max_iterations: 4,
				},
				model: "gpt41Mini",
			},
			{
				nodeKey: "image_quality_bad_worker",
				nodeType: "worker",
				x: 620,
				y: 220,
				config: {
					system_message:
						"You are the BAD image-quality specialist. Use this route only when the image quality is not acceptable for downstream document analysis. Given an image URL, explain in detail why the image is bad. Be specific about failure points such as blur, motion blur, poor exposure, glare, cropping, skew/perspective distortion, low resolution, illegible text, and compression artifacts. Include concrete remediation steps so the user can retake the image successfully. End with a one-line verdict that starts with 'Verdict: BAD'.",
					max_iterations: 4,
				},
				model: "gpt41Mini",
			},
			{
				nodeKey: "quality_review_supervisor",
				nodeType: "supervisor",
				x: 320,
				y: 140,
				inputKey: "temp_url",
				outputKey: "quality_review",
				config: {
					members: ["image_quality_good_worker", "image_quality_bad_worker"],
					input_mode: "image_url",
					input_prompt:
						"Route this image to exactly one specialist based on quality. After that specialist responds, finish.",
					max_iterations: 10,
				},
				model: "gpt41Mini",
			},
		],
		edges: [],
	},
	documentSegmentation: {
		name: "Document Segmentation Showcase",
		description:
			"Generates a short prompt from the image, runs prompt-based segmentation, and summarizes the derived output.",
		entryNode: "suggest_segment_prompt",
		nodes: [
			{
				nodeKey: "suggest_segment_prompt",
				nodeType: "worker",
				x: 80,
				y: 140,
				inputKey: "temp_url",
				outputKey: "segmentation_prompt",
				config: {
					system_message:
						"You create short segmentation prompts from images. Return only the most important visible subject as a concise noun phrase of one to four words. Do not add punctuation, explanations, or multiple options.",
					max_iterations: 2,
					input_mode: "image_url",
					input_prompt:
						"Look at this image and return the single best subject to segment as a short noun phrase.",
				},
				model: "gpt41Mini",
			},
			{
				nodeKey: "lang_segment",
				nodeType: "tool",
				x: 360,
				y: 140,
				tool: "createDocSeg",
				config: {
					input_mapping: {
						model_provider: "_const:REPLICATE",
						model_name: "_const:tmappdev/lang-segment-anything",
						model_version: `_const:${langSegmentAnythingVersion}`,
						input_params: {
							text_prompt: "segmentation_prompt",
						},
					},
					output_mapping: {
						segmentation_id: "lang_segmentation_id",
						segmented_document_id: "lang_segmented_document_id",
						segmented_temp_url: "lang_segmented_temp_url",
						result: "lang_segmentation_result",
					},
				},
			},
			{
				nodeKey: "describe_lang_segment",
				nodeType: "worker",
				x: 640,
				y: 140,
				inputKey: "lang_segmented_temp_url",
				outputKey: "lang_segment_summary",
				config: {
					system_message:
						"You are a segmentation analyst. Given a prompt-driven segmented image, explain what object the mask appears to isolate and whether the result is plausible. Keep the response to one concise paragraph.",
					max_iterations: 3,
					input_mode: "image_url",
					input_prompt:
						"Describe the prompt-driven segmentation result and the object it isolates.",
				},
				model: "gpt41Mini",
			},
		],
		edges: [
			{ fromNode: "suggest_segment_prompt", toNode: "lang_segment" },
			{ fromNode: "lang_segment", toNode: "describe_lang_segment" },
			{ fromNode: "describe_lang_segment", toNode: "END" },
		],
	},
	semanticDocumentSegmentation: {
		name: "Semantic Document Segmentation Showcase",
		description:
			"Runs semantic segmentation on an image and summarizes the derived segmented output.",
		entryNode: "semantic_segment",
		nodes: [
			{
				nodeKey: "semantic_segment",
				nodeType: "tool",
				x: 80,
				y: 140,
				tool: "createDocSeg",
				config: {
					input_mapping: {
						model_provider: "_const:REPLICATE",
						model_name: "_const:cjwbw/semantic-segment-anything",
						model_version: `_const:${semanticSegmentAnythingVersion}`,
						input_params: {
							output_json: true,
						},
					},
					output_mapping: {
						segmentation_id: "semantic_segmentation_id",
						segmented_document_id: "semantic_segmented_document_id",
						segmented_temp_url: "semantic_segmented_temp_url",
						result: "semantic_segmentation_result",
					},
				},
			},
			{
				nodeKey: "describe_semantic_segment",
				nodeType: "worker",
				x: 360,
				y: 140,
				inputKey: "semantic_segmented_temp_url",
				outputKey: "semantic_segment_summary",
				config: {
					system_message:
						"You are a segmentation analyst. Given a semantically segmented image, explain what regions or boundaries the mask appears to capture and whether the output looks coherent. Keep the response to one concise paragraph.",
					max_iterations: 3,
					input_mode: "image_url",
					input_prompt:
						"Describe the semantic segmentation result and the scene regions it appears to isolate.",
				},
				model: "gpt41Mini",
			},
		],
		edges: [
			{ fromNode: "semantic_segment", toNode: "describe_semantic_segment" },
			{ fromNode: "describe_semantic_segment", toNode: "END" },
		],
	},
	ocrKeywordRouter: {
		name: "OCR Keyword Condition Router",
		description:
			"Extracts OCR text, branches deterministically on keywords, and saves a specialist summary.",
		entryNode: "extract_ocr",
		nodes: [
			{
				nodeKey: "extract_ocr",
				nodeType: "tool",
				x: 80,
				y: 140,
				tool: "createDocOCR",
				config: {
					input_mapping: {
						model_provider: "_const:REPLICATE",
						model_name: "_const:lucataco/deepseek-ocr",
						model_version: `_const:${deepseekOCRVersion}`,
						input_params: {
							task_type: "_const:Convert to Markdown",
						},
					},
					output_mapping: {
						ocr_result_id: "ocr_result_id",
						text: "ocr_text",
						result: "ocr_raw_result",
					},
				},
			},
			{
				nodeKey: "route_keyword",
				nodeType: "condition",
				x: 320,
				y: 140,
				outputKey: "contains_urgent",
				config: {
					source_key: "ocr_text",
					operator: "contains",
					value: "URGENT",
					case_sensitive: false,
					true_target: "urgent_notice_specialist",
					false_target: "general_notice_specialist",
				},
			},
			{
				nodeKey: "urgent_notice_specialist",
				nodeType: "worker",
				x: 620,
				y: 60,
				inputKey: "ocr_text",
				outputKey: "notice_summary",
				config: {
					system_message:
						"You review OCR text for urgent operational notices. Summarize the alert, the action required, and the deadline in one concise paragraph.",
					max_iterations: 3,
					input_prompt:
						"Summarize why this OCR result should be treated as urgent and what action it requires.",
				},
				model: "gpt41Mini",
			},
			{
				nodeKey: "general_notice_specialist",
				nodeType: "worker",
				x: 620,
				y: 220,
				inputKey: "ocr_text",
				outputKey: "notice_summary",
				config: {
					system_message:
						"You review OCR text for routine notices. Summarize the main schedule or instruction in one concise paragraph without escalating urgency.",
					max_iterations: 3,
					input_prompt:
						"Summarize the routine notice and the main instruction from this OCR result.",
				},
				model: "gpt41Mini",
			},
			{
				nodeKey: "save_notice_summary",
				nodeType: "tool",
				x: 920,
				y: 140,
				tool: "createDocDesc",
				config: {
					input_mapping: {
						text: "notice_summary",
						model_provider: "_const:OPENAI",
						model_name: "_const:gpt-4.1-mini",
						model_version: "_const:",
					},
				},
			},
		],
		edges: [
			{ fromNode: "extract_ocr", toNode: "route_keyword" },
			{ fromNode: "route_keyword", toNode: "urgent_notice_specialist" },
			{ fromNode: "route_keyword", toNode: "general_notice_specialist" },
			{ fromNode: "urgent_notice_specialist", toNode: "save_notice_summary" },
			{ fromNode: "general_notice_specialist", toNode: "save_notice_summary" },
			{ fromNode: "save_notice_summary", toNode: "END" },
		],
	},
	ocrReviewSupervisor: {
		name: "OCR Review Supervisor",
		description:
			"Extracts OCR text with confidence metadata, routes it through an LLM supervisor, and saves the final review summary.",
		entryNode: "extract_ocr_confident",
		nodes: [
			{
				nodeKey: "extract_ocr_confident",
				nodeType: "tool",
				x: 80,
				y: 140,
				tool: "createDocOCR",
				config: {
					input_mapping: {
						model_provider: "_const:REPLICATE",
						model_name: "_const:mind-ware/dots-ocr-with-confidence",
						model_version: `_const:${dotsOCRVersion}`,
						input_params: {
							return_confidence: true,
							confidence_threshold: 0.7,
						},
					},
					output_mapping: {
						ocr_result_id: "ocr_result_id",
						text: "ocr_text",
						avg_confidence: "ocr_avg_confidence",
						result: "ocr_raw_result",
					},
				},
			},
			{
				nodeKey: "ocr_review_supervisor",
				nodeType: "supervisor",
				x: 320,
				y: 140,
				inputKey: "ocr_text",
				outputKey: "ocr_review_summary",
				config: {
					members: ["billing_ocr_specialist", "operations_ocr_specialist"],
					input_prompt:
						"Route this OCR text to exactly one specialist. After the specialist responds, finish and hand off to save_review_summary.",
					reasoning_effort: "low",
					max_output_tokens: 4096,
					max_iterations: 6,
					finish_target: "save_review_summary",
				},
				model: "gpt56Luna",
			},
			{
				nodeKey: "billing_ocr_specialist",
				nodeType: "worker",
				x: 620,
				y: 60,
				config: {
					system_message:
						"You are the billing OCR specialist. When the OCR text looks like an invoice, receipt, bill, or payment request, summarize the vendor, amount, due date, and next billing action in one concise paragraph.",
					reasoning_effort: "low",
					max_output_tokens: 4096,
					max_iterations: 3,
				},
				model: "gpt56Luna",
			},
			{
				nodeKey: "operations_ocr_specialist",
				nodeType: "worker",
				x: 620,
				y: 220,
				config: {
					system_message:
						"You are the operations OCR specialist. When the OCR text looks like a memo, checklist, schedule, or facilities instruction, summarize the operational action items, timing, and owner in one concise paragraph.",
					reasoning_effort: "low",
					max_output_tokens: 4096,
					max_iterations: 3,
				},
				model: "gpt56Luna",
			},
			{
				nodeKey: "save_review_summary",
				nodeType: "tool",
				x: 920,
				y: 140,
				tool: "createDocDesc",
				config: {
					input_mapping: {
						text: "ocr_review_summary",
						model_provider: "_const:OPENAI",
						model_name: "_const:gpt-5.6-luna",
						model_version: "_const:",
					},
				},
			},
		],
		edges: [
			{ fromNode: "extract_ocr_confident", toNode: "ocr_review_supervisor" },
			{ fromNode: "ocr_review_supervisor", toNode: "save_review_summary" },
			{ fromNode: "save_review_summary", toNode: "END" },
		],
	},
	imageQualityGate: {
		name: "Image Quality Gate",
		description:
			"Asks a decision model whether an uploaded image is sharp, then runs OCR only when the sharpness probability clears the threshold.",
		entryNode: "quality_gate",
		nodes: [
			{
				nodeKey: "quality_gate",
				nodeType: "decision",
				x: 80,
				y: 140,
				inputKey: "temp_url",
				outputKey: "quality",
				config: {
					input_mode: "image_url",
					questions: imageQualityGateQuestions,
				},
				model: "gpt6LunaDecisions",
			},
			{
				nodeKey: "route_quality",
				nodeType: "condition",
				x: 320,
				y: 140,
				config: {
					source_key: "quality",
					source_path: "sharp.probability",
					operator: "gte",
					value: "0.8",
					case_sensitive: false,
					true_target: "extract_ocr",
					false_target: "END",
				},
			},
			{
				nodeKey: "extract_ocr",
				nodeType: "tool",
				x: 620,
				y: 140,
				tool: "createDocOCR",
				config: {
					input_mapping: {
						model_provider: "_const:REPLICATE",
						model_name: "_const:lucataco/deepseek-ocr",
						model_version: `_const:${deepseekOCRVersion}`,
						input_params: {
							task_type: "_const:Convert to Markdown",
						},
					},
					output_mapping: {
						ocr_result_id: "ocr_result_id",
						text: "ocr_text",
						result: "ocr_raw_result",
					},
				},
			},
		],
		edges: [
			{ fromNode: "quality_gate", toNode: "route_quality" },
			{ fromNode: "route_quality", toNode: "extract_ocr" },
			{ fromNode: "route_quality", toNode: "END" },
			{ fromNode: "extract_ocr", toNode: "END" },
		],
	},
});

export type WorkflowDefinitionKey = keyof typeof WORKFLOW_DEFINITIONS;

export function buildWorkflowDraft(
	key: WorkflowDefinitionKey,
	catalog: CatalogIds,
): WorkflowDraft {
	const definition = WORKFLOW_DEFINITIONS[key];
	return {
		...definition,
		nodes: definition.nodes.map(({ model, tool, ...node }) => ({
			...node,
			modelId: model ? catalog.models[model] : null,
			toolIds: tool ? [catalog.tools[tool]] : [],
		})),
	};
}

// The bootstrap finds a workflow by its ID, so an ID never changes.
export const EXAMPLE_WORKFLOWS: ReadonlyArray<{
	id: string;
	key: WorkflowDefinitionKey;
}> = [
	{
		id: "01a2b630-881f-78ca-89d8-5ad39b8ecda0",
		key: "documentProcessingPipeline",
	},
	{
		id: "01a2b630-8820-7ad3-bd72-d6437e73b7f6",
		key: "imageQualityReview",
	},
	{
		id: "01a2b630-8821-7980-b6ba-7eaba31ab68c",
		key: "documentSegmentation",
	},
	{
		id: "01a2b630-8822-7601-a6aa-eb04f00ec31e",
		key: "semanticDocumentSegmentation",
	},
	{
		id: "01a2b630-8823-72e3-9b48-46c3ff37c56e",
		key: "ocrKeywordRouter",
	},
	{
		id: "01a2b630-8824-79be-8a65-6e298f680877",
		key: "ocrReviewSupervisor",
	},
	{
		id: "01a2b630-8825-7679-97ee-bfec0e58a4bc",
		key: "imageQualityGate",
	},
];
