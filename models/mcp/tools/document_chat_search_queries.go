package tools

import (
	"context"
	"fmt"
	"slices"
	"strings"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"gorm.io/gorm"
)

func runRecentDocumentBrowse(
	ctx context.Context,
	db *gorm.DB,
	scope ChatDocumentScope,
	limit int,
) ([]documentSearchRow, error) {
	filters, args := buildDocumentScopeFilters("d", scope)
	query := fmt.Sprintf(`
		SELECT
			d.id AS document_id,
			d.object_key,
			d.content_type,
			d.size_bytes,
			d.project_id,
			p.name AS project_name,
			d.api_key_id,
			ak.name AS api_key_name,
			COALESCE(latest_description.text, '') AS description_text,
			COALESCE(latest_ocr.text, '') AS ocr_text,
			EXTRACT(EPOCH FROM d.created_at)::float8 AS score,
			d.created_at
		FROM documents d
		INNER JOIN projects p ON p.id = d.project_id
		LEFT JOIN apikeys ak ON ak.id = d.api_key_id
		LEFT JOIN LATERAL (
			SELECT dd.text
			FROM document_descriptions dd
			WHERE dd.document_id = d.id
			ORDER BY dd.created_at DESC
			LIMIT 1
		) latest_description ON TRUE
		LEFT JOIN LATERAL (
			SELECT dor.text
			FROM document_ocr_results dor
			WHERE dor.document_id = d.id
			ORDER BY dor.created_at DESC
			LIMIT 1
		) latest_ocr ON TRUE
		WHERE NOT EXISTS (
			SELECT 1
			FROM document_segmentations ds_hidden
			WHERE ds_hidden.segmented_document_id = d.id
		)
			AND %s
		ORDER BY d.created_at DESC
		LIMIT ?
	`, filters)

	var rows []documentSearchRow
	queryArgs := append(args, limit)
	if err := db.WithContext(ctx).Raw(query, queryArgs...).Scan(&rows).Error; err != nil {
		return nil, fmt.Errorf("browse_documents_in_scope query failed: %w", err)
	}

	return rows, nil
}

// Visible documents exclude the images that segmentation made from others.
const visibleDocumentFilter = `NOT EXISTS (
	SELECT 1
	FROM document_segmentations ds_hidden
	WHERE ds_hidden.segmented_document_id = d.id
)`

// buildRankedDocumentQuery adds what a match shows to the ranked subquery,
// which gives document_id and score. The texts are read for these rows only.
func buildRankedDocumentQuery(ranked string) string {
	return fmt.Sprintf(`
		SELECT
			d.id AS document_id,
			d.object_key,
			d.content_type,
			d.size_bytes,
			d.project_id,
			p.name AS project_name,
			d.api_key_id,
			ak.name AS api_key_name,
			COALESCE(latest_description.text, '') AS description_text,
			COALESCE(latest_ocr.text, '') AS ocr_text,
			GREATEST(0.0, ranked.score) AS score,
			d.created_at
		FROM (%s) ranked
		INNER JOIN documents d ON d.id = ranked.document_id
		INNER JOIN projects p ON p.id = d.project_id
		LEFT JOIN apikeys ak ON ak.id = d.api_key_id
		LEFT JOIN LATERAL (
			SELECT dd.text
			FROM document_descriptions dd
			WHERE dd.document_id = d.id
			ORDER BY dd.created_at DESC
			LIMIT 1
		) latest_description ON TRUE
		LEFT JOIN LATERAL (
			SELECT dor.text
			FROM document_ocr_results dor
			WHERE dor.document_id = d.id
			ORDER BY dor.created_at DESC
			LIMIT 1
		) latest_ocr ON TRUE
		ORDER BY ranked.score DESC, d.created_at DESC
	`, ranked)
}

// anyWordOfQuery is a text search query that matches when one word of the
// user's query does. It is 'T' when a text without any of the words can match
// too, as for "-crate". The planner evaluates it once.
func anyWordOfQuery(configuration string) string {
	return fmt.Sprintf(
		`regexp_replace(querytree(websearch_to_tsquery('%s', ?)), ' (&|<->|<[0-9]+>) ', ' | ', 'g')`,
		configuration,
	)
}

// buildLexicalCandidateFilter keeps the documents with at least one word of the
// query in one of their texts. The words can be in different texts, so this only
// says which documents are worth joining and ranking.
func buildLexicalCandidateFilter() string {
	english, simple := anyWordOfQuery("english"), anyWordOfQuery("simple")
	storedMatch := fmt.Sprintf(
		"search_english @@ %s::tsquery OR search_simple @@ %s::tsquery", english, simple,
	)
	match := func(column string) string {
		return fmt.Sprintf(
			"to_tsvector('english', %[1]s) @@ %[2]s::tsquery OR to_tsvector('simple', %[1]s) @@ %[3]s::tsquery",
			column, english, simple,
		)
	}
	return fmt.Sprintf(`(
		%s = 'T'
		OR %s = 'T'
		OR d.id IN (
			SELECT document_id FROM document_descriptions WHERE %s
			UNION ALL
			SELECT document_id FROM document_ocr_results WHERE %s
		)
		OR %s
		OR d.project_id IN (SELECT id FROM projects WHERE %s)
		OR d.api_key_id IN (SELECT id FROM apikeys WHERE %s)
	)`, english, simple, storedMatch, storedMatch, match("d.object_key"), match("name"), match("name"))
}

// buildLexicalQuery joins the stored text search of the latest description and
// the latest OCR text with that of the object key, project name and API key
// name. The first result is the query, the second how often it takes the user's
// query before the scope's arguments.
func buildLexicalQuery(filters string, useIndex bool) (string, int) {
	match := `(
		content.english @@ websearch_to_tsquery('english', ?)
		OR content.simple @@ websearch_to_tsquery('simple', ?)
	)`
	if useIndex {
		match += " AND " + buildLexicalCandidateFilter()
	}
	// OFFSET 0 keeps the joined text search from being built again for each use.
	query := buildRankedDocumentQuery(fmt.Sprintf(`
		SELECT
			d.id AS document_id,
			GREATEST(
				ts_rank_cd(content.english, websearch_to_tsquery('english', ?)),
				ts_rank_cd(content.simple, websearch_to_tsquery('simple', ?))
			) AS score
		FROM documents d
		INNER JOIN projects p ON p.id = d.project_id
		LEFT JOIN apikeys ak ON ak.id = d.api_key_id
		LEFT JOIN LATERAL (
			SELECT dd.search_english, dd.search_simple
			FROM document_descriptions dd
			WHERE dd.document_id = d.id
			ORDER BY dd.created_at DESC
			LIMIT 1
		) description ON TRUE
		LEFT JOIN LATERAL (
			SELECT dor.search_english, dor.search_simple
			FROM document_ocr_results dor
			WHERE dor.document_id = d.id
			ORDER BY dor.created_at DESC
			LIMIT 1
		) ocr ON TRUE
		CROSS JOIN LATERAL (
			SELECT
				COALESCE(description.search_english, '') || COALESCE(ocr.search_english, '')
					|| to_tsvector('english', names.text) AS english,
				COALESCE(description.search_simple, '') || COALESCE(ocr.search_simple, '')
					|| to_tsvector('simple', names.text) AS simple
			FROM (SELECT d.object_key || ' ' || p.name || ' ' || COALESCE(ak.name, '') AS text) names
			OFFSET 0
		) content
		WHERE %s
			AND %s
			AND %s
		ORDER BY score DESC, d.created_at DESC
		LIMIT ?
	`, match, visibleDocumentFilter, filters))
	return query, 2 + strings.Count(match, "?")
}

func runLexicalDocumentSearch(
	ctx context.Context,
	db *gorm.DB,
	scope ChatDocumentScope,
	normalizedQuery string,
	limit int,
) ([]documentSearchRow, error) {
	filters, args := buildDocumentScopeFilters("d", scope)
	useIndex, err := isLargeSearchScope(db.WithContext(ctx), filters, args)
	if err != nil {
		return nil, err
	}
	return runLexicalQuery(ctx, db, scope, normalizedQuery, limit, useIndex)
}

func runLexicalQuery(
	ctx context.Context,
	db *gorm.DB,
	scope ChatDocumentScope,
	normalizedQuery string,
	limit int,
	useIndex bool,
) ([]documentSearchRow, error) {
	filters, args := buildDocumentScopeFilters("d", scope)
	query, uses := buildLexicalQuery(filters, useIndex)
	queryArgs := slices.Repeat([]any{normalizedQuery}, uses)
	queryArgs = append(queryArgs, args...)
	queryArgs = append(queryArgs, limit)

	var rows []documentSearchRow
	if err := db.WithContext(ctx).Raw(query, queryArgs...).Scan(&rows).Error; err != nil {
		return nil, fmt.Errorf("search_documents_in_scope lexical query failed: %w", err)
	}

	return rows, nil
}

// buildDescriptionSemanticQuery ranks documents by the vector of their latest
// description.
func buildDescriptionSemanticQuery(filters string, useIndex bool) string {
	const latestDescription = `dd.id = (
		SELECT latest.id
		FROM document_descriptions latest
		WHERE latest.document_id = d.id
		ORDER BY latest.created_at DESC
		LIMIT 1
	)`
	if useIndex {
		return buildRankedDocumentQuery(fmt.Sprintf(`
			SELECT dd.document_id, 1 - nearest.distance AS score
			FROM (
				SELECT
					dde.document_description_id,
					dde.embedding::vector(%[1]d) <=> ?::vector(%[1]d) AS distance
				FROM document_description_embeddings dde
				WHERE dde.model_id = ?
					AND dde.embedding_dim = %[1]d
					AND (
						SELECT TRUE
						FROM document_descriptions dd
						INNER JOIN documents d ON d.id = dd.document_id
						WHERE dd.id = dde.document_description_id
							AND %[2]s
							AND %[3]s
							AND %[4]s
					)
				ORDER BY distance
				LIMIT ?
			) nearest
			INNER JOIN document_descriptions dd ON dd.id = nearest.document_description_id
		`, openAITextEmbeddingDim, latestDescription, visibleDocumentFilter, filters))
	}
	return buildRankedDocumentQuery(fmt.Sprintf(`
		SELECT d.id AS document_id, 1 - (dde.embedding <=> ?::vector) AS score
		FROM documents d
		INNER JOIN LATERAL (
			SELECT latest.id
			FROM document_descriptions latest
			WHERE latest.document_id = d.id
			ORDER BY latest.created_at DESC
			LIMIT 1
		) dd ON TRUE
		INNER JOIN document_description_embeddings dde
			ON dde.document_description_id = dd.id
			AND dde.model_id = ?
			AND dde.embedding_dim = %d
		WHERE %s
			AND %s
		ORDER BY score DESC, d.created_at DESC
		LIMIT ?
	`, openAITextEmbeddingDim, visibleDocumentFilter, filters))
}

func runDescriptionSemanticSearch(
	ctx context.Context,
	db *gorm.DB,
	scope ChatDocumentScope,
	queryEmbedding string,
	model *dbmodels.Model,
	limit int,
) ([]documentSearchRow, error) {
	filters, args := buildDocumentScopeFilters("d", scope)
	queryArgs := append([]any{queryEmbedding, model.ID}, args...)
	queryArgs = append(queryArgs, limit)

	return runVectorSearch(ctx, db, filters, args, limit, func(tx *gorm.DB, useIndex bool) ([]documentSearchRow, error) {
		var rows []documentSearchRow
		if err := tx.Raw(buildDescriptionSemanticQuery(filters, useIndex), queryArgs...).Scan(&rows).Error; err != nil {
			return nil, fmt.Errorf(
				"search_documents_in_scope description semantic query failed: %w",
				err,
			)
		}
		return rows, nil
	})
}
