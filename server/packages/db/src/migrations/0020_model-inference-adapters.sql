-- Each image model row names the adapter that runs it. ensureCatalog leaves
-- existing rows untouched, so they get their names here.
-- Keys are only added: the MCP service of the previous release may still be
-- running, and it knows only the old values of "ocr_adapter". The new service
-- reads "text_reader_adapter" and ignores the old key.
UPDATE "models"
SET "config" = "config" || '{"segmentation_adapter": "replicate_segmentation"}'
WHERE "provider" = 'REPLICATE'
	AND lower(btrim("type")) = 'segmentation'
	AND jsonb_typeof("config") = 'object'
	AND NOT "config" ? 'segmentation_adapter';--> statement-breakpoint
UPDATE "models"
SET "config" = "config" || jsonb_build_object('text_reader_adapter', 'replicate_' || lower(btrim("config" ->> 'ocr_adapter')))
WHERE "provider" = 'REPLICATE'
	AND lower(btrim("type")) = 'ocr'
	AND lower(btrim("config" ->> 'ocr_adapter')) IN ('deepseek_markdown', 'dots_confidence')
	AND NOT "config" ? 'text_reader_adapter';--> statement-breakpoint
UPDATE "models"
SET "config" = "config" || '{"embedding_adapter": "replicate_clip"}'
WHERE "provider" = 'REPLICATE'
	AND "name" = 'openai/clip'
	AND lower(btrim("type")) = 'embedding'
	AND jsonb_typeof("config") = 'object'
	AND NOT "config" ? 'embedding_adapter';
