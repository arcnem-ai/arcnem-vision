-- "text_reader_adapter" replaced "ocr_adapter" in migration 0020, which kept the
-- old key for the MCP service of that release. Nothing reads it any more.
-- A row that never got the new name keeps the old key: the OCR tool refuses the
-- row, and the key is the only record of the adapter that it needs.
UPDATE "models"
SET "config" = "config" - 'ocr_adapter'
WHERE jsonb_typeof("config") = 'object'
	AND "config" ? 'ocr_adapter'
	AND "config" ? 'text_reader_adapter';
