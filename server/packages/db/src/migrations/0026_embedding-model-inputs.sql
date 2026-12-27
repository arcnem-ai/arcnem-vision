-- The embedding tools take an optional model. A tool node only sends the fields
-- in the stored schema, and ensureCatalog leaves existing rows untouched, so they
-- get the new fields here. A description that was changed is kept.
UPDATE "tools" AS "t"
SET "input_schema" = jsonb_set("t"."input_schema", '{properties}', '{"model_provider": {"type": "string", "description": "Provider of the embedding model. Leave out to use CLIP."}, "model_name": {"type": "string", "description": "Name of the embedding model. Leave out to use CLIP."}, "model_version": {"type": "string", "description": "Version of the embedding model. Leave out if it has none, or to use CLIP."}}'::jsonb || ("t"."input_schema" -> 'properties')),
	"description" = CASE WHEN "t"."description" = "new"."before" THEN "new"."after" ELSE "t"."description" END,
	"updated_at" = now()
FROM (VALUES
	('create_document_embedding', 'Generate a CLIP embedding for a document image and save it to the database.', 'Generate an embedding for a document image and save it to the database. Uses CLIP unless a model is given.'),
	('create_description_embedding', 'Generate a CLIP text embedding for a document description and save it to the database.', 'Generate a text embedding for a document description and save it to the database. Uses CLIP unless a model is given.'),
	('find_similar_documents', 'Find documents with similar CLIP embeddings using cosine distance.', 'Find documents with similar embeddings of one model using cosine distance. Uses CLIP unless a model is given.'),
	('find_similar_descriptions', 'Find document descriptions with similar CLIP embeddings using cosine distance.', 'Find document descriptions with similar embeddings of one model using cosine distance. Uses CLIP unless a model is given.')
) AS "new" ("name", "before", "after")
WHERE "t"."name" = "new"."name"
	AND jsonb_typeof("t"."input_schema" -> 'properties') = 'object'
	AND NOT ("t"."input_schema" -> 'properties') ?& array['model_provider', 'model_name', 'model_version'];
