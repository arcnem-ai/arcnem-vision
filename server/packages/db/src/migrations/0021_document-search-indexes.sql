DROP INDEX "document_embeddings_embedding_cosine_1536_idx";--> statement-breakpoint
ALTER TABLE "document_descriptions" ADD COLUMN "search_english" "tsvector" GENERATED ALWAYS AS (to_tsvector('english', left("text", 100000))) STORED NOT NULL;--> statement-breakpoint
ALTER TABLE "document_descriptions" ADD COLUMN "search_simple" "tsvector" GENERATED ALWAYS AS (to_tsvector('simple', left("text", 100000))) STORED NOT NULL;--> statement-breakpoint
ALTER TABLE "document_ocr_results" ADD COLUMN "search_english" "tsvector" GENERATED ALWAYS AS (to_tsvector('english', left("text", 100000))) STORED NOT NULL;--> statement-breakpoint
ALTER TABLE "document_ocr_results" ADD COLUMN "search_simple" "tsvector" GENERATED ALWAYS AS (to_tsvector('simple', left("text", 100000))) STORED NOT NULL;--> statement-breakpoint
CREATE INDEX "document_descriptions_text_search_idx" ON "document_descriptions" USING gin ("search_english","search_simple");--> statement-breakpoint
CREATE INDEX "document_ocr_results_text_search_idx" ON "document_ocr_results" USING gin ("search_english","search_simple");