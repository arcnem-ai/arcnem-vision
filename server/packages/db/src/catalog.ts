import { inArray } from "drizzle-orm";
import type { PGDB } from "./client/getDB";
import { models, tools } from "./schema";

// The model and tool catalog every installation needs. The local seed and the
// production bootstrap both insert it; existing rows are left untouched, so a
// changed row here also needs a data migration. The adapter names must match
// models/mcp/inference/adapter.go and models/agents/clients/decider.go.

export const semanticSegmentAnythingVersion =
	"b2691db53f2d96add0051a4a98e7a3861bd21bf5972031119d344d956d2f8256";
export const langSegmentAnythingVersion =
	"891411c38a6ed2d44c004b7b9e44217df7a5b07848f29ddefd2e28bc7cbf93bc";
// SAM 3 of Meta, run by VuFinder: https://replicate.com/vufinder/sam3
export const sam3Version =
	"1bf97763d5dfd3a1584adca913a8ef4b43c684fca97e04e39e4c50a3a5e09650";
export const deepseekOCRVersion =
	"cb3b474fbfc56b1664c8c7841550bccecbe7b74c30e45ce938ffca1180b4dff5";
export const dotsOCRVersion =
	"91ce60f4885d7ca6e095755e25d0f9ff2bcfe963c816937ece4be50d811f26c4";

const semanticSegmentationInputSchema = {
	type: "object",
	properties: {
		image: { type: "string", description: "Input image" },
		output_json: { type: "boolean", default: true },
	},
	required: ["image"],
} as const;

const semanticSegmentationOutputSchema = {
	type: "object",
	title: "ModelOutput",
	properties: {
		img_out: { type: "string", format: "uri", title: "Img Out" },
		json_out: { type: "string", format: "uri", title: "Json Out" },
	},
	required: ["img_out"],
} as const;

const semanticSegmentationModelConfig = {
	input_image_field: "image",
	input_defaults: {
		output_json: true,
	},
	result_path: "json_out",
	result_source: "url_json",
	output_image_path: "img_out",
	segmentation_adapter: "replicate_segmentation",
} as const;

const langSegmentationInputSchema = {
	type: "object",
	properties: {
		image: { type: "string", description: "Path to the input image" },
		text_prompt: {
			type: "string",
			description: "Text prompt for segmentation",
		},
	},
	required: ["image", "text_prompt"],
} as const;

const langSegmentationOutputSchema = {
	type: "string",
	format: "uri",
	title: "Output",
} as const;

const langSegmentationModelConfig = {
	input_image_field: "image",
	input_defaults: {},
	result_path: "$",
	result_source: "raw",
	output_image_path: "$",
	segmentation_adapter: "replicate_segmentation",
} as const;

// What a workflow sends. The adapter turns text_prompt into the model's own
// "prompts" and sets the options that shape its answer.
const sam3InputSchema = {
	type: "object",
	properties: {
		image: { type: "string", description: "Input image" },
		text_prompt: {
			type: "string",
			description: "A short name of what to find",
		},
		confidence_threshold: { type: "number", default: 0.5 },
	},
	required: ["image", "text_prompt"],
} as const;

// The common mask result, MaskResult in models/mcp/inference/masks.go.
const maskResultSchema = {
	type: "object",
	properties: {
		masks: {
			type: "array",
			items: {
				type: "object",
				properties: {
					label: { type: "string" },
					score: { type: ["number", "null"] },
					box: {
						type: ["array", "null"],
						items: { type: "number" },
						description: "x_min, y_min, x_max, y_max as fractions of the image",
					},
					rle: {
						type: "object",
						description: "The pixels, in COCO's compressed run-length encoding",
						properties: {
							size: { type: "array", items: { type: "integer" } },
							counts: { type: "string" },
						},
					},
				},
				required: ["label", "score", "box"],
			},
		},
	},
	required: ["masks"],
} as const;

const sam3ModelConfig = {
	input_image_field: "image",
	input_defaults: { confidence_threshold: 0.5 },
	segmentation_adapter: "replicate_sam3",
	// A cold start took more than five minutes in the model's public example.
	timeout_seconds: 420,
	// Replicate's price of an L40S on the model's page, read on 2026-12-24.
	price: { usd: 0.000975, per: "second" },
} as const;

const deepseekOCRInputSchema = {
	type: "object",
	properties: {
		image: { type: "string", description: "Input image" },
		task_type: {
			type: "string",
			enum: ["General OCR", "Convert to Markdown", "Table OCR", "Formula OCR"],
		},
		reference_text: { type: "string" },
		resolution_size: {
			type: "string",
			enum: ["1024", "768", "1280"],
		},
	},
	required: ["image"],
} as const;

const deepseekOCROutputSchema = {
	type: "string",
} as const;

const deepseekOCRModelConfig = {
	input_image_field: "image",
	input_defaults: {
		task_type: "Convert to Markdown",
	},
	text_reader_adapter: "replicate_deepseek_markdown",
} as const;

const dotsOCRInputSchema = {
	type: "object",
	properties: {
		image: { type: "string", description: "Input image" },
		return_confidence: { type: "boolean", default: true },
		confidence_threshold: { type: "number", default: 0.7 },
	},
	required: ["image"],
} as const;

const dotsOCROutputSchema = {
	type: "object",
	properties: {
		text: { type: "string" },
		avg_confidence: { type: "number" },
		low_confidence_count: { type: "number" },
		word_confidences: {
			type: "array",
			items: {
				type: "object",
				properties: {
					word: { type: "string" },
					confidence: { type: "number" },
				},
			},
		},
	},
} as const;

const dotsOCRModelConfig = {
	input_image_field: "image",
	input_defaults: {
		return_confidence: true,
		confidence_threshold: 0.7,
	},
	text_reader_adapter: "replicate_dots_confidence",
} as const;

// Google's prices of the paid tier, read on 2026-12-25: $0.45 and $0.20 for a
// million tokens.
const geminiEmbedding2ModelConfig = {
	price: [
		{ usd: 0.00000045, per: "image_token" },
		{ usd: 0.0000002, per: "text_token" },
	],
	embedding_adapter: "google_embedding",
} as const;

// Optional: the embedding tools use CLIP when a node names no model.
const embeddingModelProperties = {
	model_provider: {
		type: "string",
		description: "Provider of the embedding model. Leave out to use CLIP.",
	},
	model_name: {
		type: "string",
		description: "Name of the embedding model. Leave out to use CLIP.",
	},
	model_version: {
		type: "string",
		description:
			"Version of the embedding model. Leave out if it has none, or to use CLIP.",
	},
} as const;

export const CATALOG_MODELS = {
	clip: {
		provider: "REPLICATE",
		name: "openai/clip",
		version: "",
		type: "embedding",
		embeddingDim: 768,
		config: { embedding_adapter: "replicate_clip" },
	},
	geminiEmbedding2: {
		provider: "GOOGLE",
		name: "gemini-embedding-2",
		version: "",
		type: "embedding",
		// As wide as CLIP, so both use the same vector index.
		embeddingDim: 768,
		config: geminiEmbedding2ModelConfig,
	},
	gpt41Mini: {
		provider: "OPENAI",
		name: "gpt-4.1-mini",
		version: "",
		type: "chat",
		config: {},
	},
	gpt56Luna: {
		provider: "OPENAI",
		name: "gpt-5.6-luna",
		version: "",
		type: "chat",
		config: {},
	},
	claudeFable52: {
		provider: "ANTHROPIC",
		name: "claude-fable-5-2",
		version: "",
		type: "chat",
		config: {},
	},
	claudeOpus56: {
		provider: "ANTHROPIC",
		name: "claude-opus-5-6",
		version: "",
		type: "chat",
		config: {},
	},
	claudeSonnet56: {
		provider: "ANTHROPIC",
		name: "claude-sonnet-5-6",
		version: "",
		type: "chat",
		config: {},
	},
	claudeHaiku55: {
		provider: "ANTHROPIC",
		name: "claude-haiku-5-5",
		version: "",
		type: "chat",
		config: {},
	},
	// Each Gemini model has its own thinking levels, and none can turn thinking off.
	gemini4Carbon: {
		provider: "GOOGLE",
		name: "gemini-4-carbon",
		version: "",
		type: "chat",
		config: { reasoning_efforts: ["low", "medium", "high"] },
	},
	gemini4Neon: {
		provider: "GOOGLE",
		name: "gemini-4-neon",
		version: "",
		type: "chat",
		config: { reasoning_efforts: ["low", "medium", "high", "xhigh"] },
	},
	geminiHelium: {
		provider: "GOOGLE",
		name: "gemini-helium",
		version: "",
		type: "chat",
		config: {
			reasoning_efforts: ["minimal", "low", "medium", "high", "xhigh"],
		},
	},
	gemini4Hydrogen: {
		provider: "GOOGLE",
		name: "gemini-4-hydrogen",
		version: "",
		type: "chat",
		config: { reasoning_efforts: ["low", "medium", "high", "xhigh"] },
	},
	gpt6LunaDecisions: {
		provider: "OPENAI",
		name: "gpt-6-luna",
		version: "",
		type: "decision",
		config: { decision_adapter: "openai_decisions" },
	},
	jev116Decisions: {
		provider: "TYPESAFE",
		// Pinned: jev-latest moves between versions.
		name: "jev-1.16.0",
		version: "",
		type: "decision",
		config: { decision_adapter: "typesafe_systemone" },
	},
	geminiDecision2: {
		provider: "GOOGLE",
		name: "gemini-decision-2",
		version: "",
		type: "decision",
		config: { decision_adapter: "google_decisions" },
	},
	semanticSegmentation: {
		provider: "REPLICATE",
		name: "cjwbw/semantic-segment-anything",
		version: semanticSegmentAnythingVersion,
		type: "segmentation",
		inputSchema: semanticSegmentationInputSchema,
		outputSchema: semanticSegmentationOutputSchema,
		config: semanticSegmentationModelConfig,
	},
	langSegmentation: {
		provider: "REPLICATE",
		name: "tmappdev/lang-segment-anything",
		version: langSegmentAnythingVersion,
		type: "segmentation",
		inputSchema: langSegmentationInputSchema,
		outputSchema: langSegmentationOutputSchema,
		config: langSegmentationModelConfig,
	},
	sam3Replicate: {
		provider: "REPLICATE",
		name: "vufinder/sam3",
		version: sam3Version,
		type: "segmentation",
		inputSchema: sam3InputSchema,
		outputSchema: maskResultSchema,
		config: sam3ModelConfig,
	},
	deepseekOCR: {
		provider: "REPLICATE",
		name: "lucataco/deepseek-ocr",
		version: deepseekOCRVersion,
		type: "ocr",
		inputSchema: deepseekOCRInputSchema,
		outputSchema: deepseekOCROutputSchema,
		config: deepseekOCRModelConfig,
	},
	dotsOCR: {
		provider: "REPLICATE",
		name: "mind-ware/dots-ocr-with-confidence",
		version: dotsOCRVersion,
		type: "ocr",
		inputSchema: dotsOCRInputSchema,
		outputSchema: dotsOCROutputSchema,
		config: dotsOCRModelConfig,
	},
} as const;

export const CATALOG_TOOLS = {
	createDocDesc: {
		name: "create_document_description",
		description: "Save an LLM-generated text description for a document.",
		inputSchema: {
			type: "object",
			properties: {
				document_id: { type: "string" },
				text: { type: "string" },
				model_provider: { type: "string" },
				model_name: { type: "string" },
				model_version: { type: "string" },
			},
			required: [
				"document_id",
				"text",
				"model_provider",
				"model_name",
				"model_version",
			],
		},
		outputSchema: {
			type: "object",
			properties: {
				description_id: { type: "string" },
				text: { type: "string" },
			},
		},
	},
	createDocEmb: {
		name: "create_document_embedding",
		description:
			"Generate an embedding for a document image and save it to the database. Uses CLIP unless a model is given.",
		inputSchema: {
			type: "object",
			properties: {
				document_id: { type: "string" },
				temp_url: { type: "string" },
				...embeddingModelProperties,
			},
			required: ["document_id", "temp_url"],
		},
		outputSchema: {
			type: "object",
			properties: {
				embedding_id: { type: "string" },
			},
		},
	},
	createDocSeg: {
		name: "create_document_segmentation",
		description:
			"Generate a document segmentation, persist the result payload, and store any derived segmented image as a document.",
		inputSchema: {
			type: "object",
			properties: {
				document_id: { type: "string" },
				temp_url: { type: "string" },
				model_provider: { type: "string" },
				model_name: { type: "string" },
				model_version: { type: "string" },
				input_params: { type: "object" },
			},
			required: [
				"document_id",
				"temp_url",
				"model_provider",
				"model_name",
				"model_version",
			],
		},
		outputSchema: {
			type: "object",
			properties: {
				segmentation_id: { type: "string" },
				segmented_document_id: {
					type: ["string", "null"],
				},
				segmented_temp_url: {
					type: ["string", "null"],
				},
				result: {},
			},
		},
	},
	createDocOCR: {
		name: "create_document_ocr",
		description:
			"Generate OCR text with a versioned model, normalize the result, and persist it for a document.",
		inputSchema: {
			type: "object",
			properties: {
				document_id: { type: "string" },
				temp_url: { type: "string" },
				model_provider: { type: "string" },
				model_name: { type: "string" },
				model_version: { type: "string" },
				input_params: { type: "object" },
			},
			required: [
				"document_id",
				"temp_url",
				"model_provider",
				"model_name",
				"model_version",
			],
		},
		outputSchema: {
			type: "object",
			properties: {
				ocr_result_id: { type: "string" },
				text: { type: "string" },
				avg_confidence: {
					type: ["number", "null"],
				},
				result: {},
			},
		},
	},
	createDescEmb: {
		name: "create_description_embedding",
		description:
			"Generate a text embedding for a document description and save it to the database. Uses CLIP unless a model is given.",
		inputSchema: {
			type: "object",
			properties: {
				document_description_id: { type: "string" },
				text: { type: "string" },
				...embeddingModelProperties,
			},
			required: ["document_description_id", "text"],
		},
		outputSchema: {
			type: "object",
			properties: {
				embedding_id: { type: "string" },
			},
		},
	},
	findSimilarDocs: {
		name: "find_similar_documents",
		description:
			"Find documents with similar embeddings of one model using cosine distance. Uses CLIP unless a model is given.",
		inputSchema: {
			type: "object",
			properties: {
				document_id: { type: "string" },
				...embeddingModelProperties,
			},
			required: ["document_id"],
		},
		outputSchema: {
			type: "object",
			properties: {
				matches: {
					type: "array",
					items: {
						type: "object",
						properties: {
							id: { type: "string" },
							distance: { type: "number" },
						},
					},
				},
			},
		},
	},
	findSimilarDescs: {
		name: "find_similar_descriptions",
		description:
			"Find document descriptions with similar embeddings of one model using cosine distance. Uses CLIP unless a model is given.",
		inputSchema: {
			type: "object",
			properties: {
				document_description_id: { type: "string" },
				...embeddingModelProperties,
			},
			required: ["document_description_id"],
		},
		outputSchema: {
			type: "object",
			properties: {
				matches: {
					type: "array",
					items: {
						type: "object",
						properties: {
							id: { type: "string" },
							distance: { type: "number" },
						},
					},
				},
			},
		},
	},
} as const;

export type CatalogIds = {
	models: Record<keyof typeof CATALOG_MODELS, string>;
	tools: Record<keyof typeof CATALOG_TOOLS, string>;
};

type CatalogDB = Pick<PGDB, "insert" | "select">;

const modelKey = (model: {
	provider: string;
	name: string;
	version: string;
	type: string | null;
}) => JSON.stringify([model.provider, model.name, model.version, model.type]);

function idsByKey<Key extends string, Entry extends { name: string }>(
	kind: string,
	entries: Record<Key, Entry>,
	findId: (entry: Entry) => string | undefined,
) {
	const ids = {} as Record<Key, string>;
	for (const key of Object.keys(entries) as Key[]) {
		const id = findId(entries[key]);
		if (!id) throw new Error(`Catalog ${kind} ${entries[key].name} is missing`);
		ids[key] = id;
	}
	return ids;
}

// Inserts missing catalog rows and returns every catalog row's ID.
export async function ensureCatalog(db: CatalogDB): Promise<CatalogIds> {
	const catalogModels = Object.values(CATALOG_MODELS);
	await db.insert(models).values(catalogModels).onConflictDoNothing();
	const modelRows = await db
		.select({
			id: models.id,
			provider: models.provider,
			name: models.name,
			version: models.version,
			type: models.type,
		})
		.from(models)
		.where(
			inArray(
				models.name,
				catalogModels.map((model) => model.name),
			),
		);
	const modelIds = new Map(modelRows.map((row) => [modelKey(row), row.id]));

	const catalogTools = Object.values(CATALOG_TOOLS);
	await db.insert(tools).values(catalogTools).onConflictDoNothing();
	const toolRows = await db
		.select({ id: tools.id, name: tools.name })
		.from(tools)
		.where(
			inArray(
				tools.name,
				catalogTools.map((tool) => tool.name),
			),
		);
	const toolIds = new Map(toolRows.map((row) => [row.name, row.id]));

	return {
		models: idsByKey("model", CATALOG_MODELS, (model) =>
			modelIds.get(modelKey(model)),
		),
		tools: idsByKey("tool", CATALOG_TOOLS, (tool) => toolIds.get(tool.name)),
	};
}
