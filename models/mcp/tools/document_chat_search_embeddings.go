package tools

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"gorm.io/gorm"
)

// The caller waits for this: a workflow step that saves a description, or a
// search.
const descriptionEmbeddingTimeout = 15 * time.Second

// A person waits for the search, which still has its text matches when this ends.
const queryEmbeddingTimeout = 10 * time.Second

// errQueryNotEmbedded marks a search text that OpenAI did not embed, so that the
// search can go on without it. Every other error of a search ends it.
var errQueryNotEmbedded = errors.New("the search text was not embedded")

type missingDescriptionEmbeddingRow struct {
	DocumentDescriptionID string `gorm:"column:document_description_id"`
	Text                  string `gorm:"column:text"`
}

func buildSemanticQueryEmbedding(ctx context.Context, query string) (string, error) {
	semanticQuery := normalizeEmbeddingText(query)
	if semanticQuery == "" {
		return "", nil
	}

	embedCtx, cancel := context.WithTimeout(ctx, queryEmbeddingTimeout)
	defer cancel()
	embedding, err := buildOpenAITextEmbedding(embedCtx, semanticQuery)
	if err != nil && ctx.Err() == nil && !errors.Is(err, errOpenAIKeyMissing) {
		return "", fmt.Errorf("%w: %w", errQueryNotEmbedded, err)
	}
	return embedding, err
}

func ensureOpenAITextEmbeddingModel(db *gorm.DB) (*dbmodels.Model, error) {
	embeddingDim := int32(openAITextEmbeddingDim)
	return ensureModelByIdentity(
		db,
		openAITextEmbeddingProvider,
		openAITextEmbeddingModelName,
		"",
		"embedding",
		&embeddingDim,
	)
}

// selectTextModelID reads the ID of the model of ensureOpenAITextEmbeddingModel
// as a part of another query.
const selectTextModelID = `(
	SELECT id FROM models
	WHERE provider = '` + openAITextEmbeddingProvider + `'
		AND name = '` + openAITextEmbeddingModelName + `'
		AND version = ''
		AND type = 'embedding'
)`

// textModelID returns the ID that selectTextModelID found, or adds the model when
// it found none.
func textModelID(db *gorm.DB, found *string) (string, error) {
	if found != nil {
		return *found, nil
	}
	model, err := ensureOpenAITextEmbeddingModel(db)
	if err != nil {
		return "", err
	}
	return model.ID, nil
}

// embedMissingDescriptionsInScope embeds at most one batch of latest
// descriptions that have no text vector, newest documents first. Descriptions
// are embedded when they are written; this catches up on the ones that were not.
func embedMissingDescriptionsInScope(
	ctx context.Context,
	db *gorm.DB,
	scope ChatDocumentScope,
	modelID string,
) error {
	filters, args := buildDocumentScopeFilters("d", scope)
	// Usually nothing is missing. Materialized, so that the planner looks for the
	// latest description of the missing ones only and not of every document.
	query := fmt.Sprintf(`
		WITH missing AS MATERIALIZED (
			SELECT dd.id, dd.document_id, dd.text
			FROM document_descriptions dd
			WHERE NOT EXISTS (
				SELECT 1
				FROM document_description_embeddings dde
				WHERE dde.document_description_id = dd.id
					AND dde.model_id = ?
					AND dde.embedding_dim = ?
			)
				AND dd.text ~ '\S'
		)
		SELECT
			dd.id AS document_description_id,
			dd.text
		FROM missing dd
		INNER JOIN documents d ON d.id = dd.document_id
		WHERE dd.id = (
				SELECT latest.id
				FROM document_descriptions latest
				WHERE latest.document_id = d.id
				ORDER BY latest.created_at DESC
				LIMIT 1
			)
			AND %s
			AND %s
		ORDER BY d.created_at DESC
		LIMIT ?
	`, visibleDocumentFilter, filters)

	var rows []missingDescriptionEmbeddingRow
	queryArgs := append([]any{modelID, openAITextEmbeddingDim}, args...)
	queryArgs = append(queryArgs, openAIEmbeddingBatchSize)
	if err := db.WithContext(ctx).Raw(query, queryArgs...).Scan(&rows).Error; err != nil {
		return fmt.Errorf(
			"search_documents_in_scope missing description embeddings query failed: %w",
			err,
		)
	}
	return embedDescriptions(ctx, db, modelID, rows)
}

// embedWrittenDescription replaces the text vector of a description that was
// just written. The description is saved already, so a failure is only logged:
// without a vector, a later search embeds it.
func embedWrittenDescription(ctx context.Context, db *gorm.DB, description savedDescription) {
	mode, err := loadDocumentSearchMode()
	if err != nil || mode != documentSearchModeHybrid {
		return
	}
	modelID, err := textModelID(db.WithContext(ctx), description.TextModelID)
	if err == nil {
		err = embedDescriptions(ctx, db, modelID, []missingDescriptionEmbeddingRow{
			{DocumentDescriptionID: description.ID, Text: description.Text},
		})
	}
	if err != nil {
		logDescriptionEmbeddingFailure(err)
	}
}

func logDescriptionEmbeddingFailure(err error) {
	log.Printf("descriptions not embedded for document search, a later search tries again: %s", embeddingFailureReason(err))
}

// embeddingFailureReason leaves out the provider's own text.
func embeddingFailureReason(err error) string {
	reason := "the request or the save failed"
	var status openAIStatusError
	if errors.As(err, &status) {
		reason = fmt.Sprintf("OpenAI answered %d", status.StatusCode)
	} else if errors.Is(err, errOpenAIKeyMissing) {
		reason = "OPENAI_API_KEY is not set"
	} else if errors.Is(err, context.DeadlineExceeded) {
		reason = "the request timed out"
	}
	return reason
}

func embedDescriptions(
	ctx context.Context,
	db *gorm.DB,
	modelID string,
	rows []missingDescriptionEmbeddingRow,
) error {
	pendingRows := make([]missingDescriptionEmbeddingRow, 0, len(rows))
	for _, row := range rows {
		if normalizeEmbeddingText(row.Text) != "" {
			pendingRows = append(pendingRows, row)
		}
	}
	if len(pendingRows) == 0 {
		return nil
	}

	ctx, cancel := context.WithTimeout(ctx, descriptionEmbeddingTimeout)
	defer cancel()

	err := embedDescriptionBatch(ctx, db, modelID, pendingRows)
	if !isOpenAIRefusal(err) {
		return err
	}
	// OpenAI refuses a whole request for one bad text. Each vector is saved at
	// once, so the next search goes on from here if the time runs out.
	for _, row := range pendingRows {
		if len(pendingRows) > 1 {
			err = embedDescriptionBatch(ctx, db, modelID, []missingDescriptionEmbeddingRow{row})
		}
		if isOpenAIRefusal(err) {
			log.Printf("description %s not embedded for document search: OpenAI refused its text", row.DocumentDescriptionID)
			continue
		}
		if err != nil {
			return err
		}
	}
	return nil
}

func isOpenAIRefusal(err error) bool {
	var status openAIStatusError
	return errors.As(err, &status) && status.StatusCode == http.StatusBadRequest
}

func embedDescriptionBatch(
	ctx context.Context,
	db *gorm.DB,
	modelID string,
	rows []missingDescriptionEmbeddingRow,
) error {
	texts := make([]string, len(rows))
	for index, row := range rows {
		texts[index] = row.Text
	}
	embeddings, err := buildOpenAITextEmbeddings(ctx, texts)
	if err != nil {
		return err
	}
	if len(embeddings) != len(rows) {
		return fmt.Errorf(
			"OpenAI embedding count mismatch: expected %d, got %d",
			len(rows),
			len(embeddings),
		)
	}
	return saveDescriptionEmbeddings(ctx, db, modelID, rows, embeddings)
}

// saveDescriptionEmbeddings skips a description that was rewritten while its
// text was embedded. The lock makes a rewrite at the same moment wait, and that
// rewrite then removes the vector saved here.
func saveDescriptionEmbeddings(
	ctx context.Context,
	db *gorm.DB,
	modelID string,
	rows []missingDescriptionEmbeddingRow,
	embeddings []string,
) error {
	values := strings.TrimSuffix(strings.Repeat("(?::uuid, ?, ?), ", len(rows)), ", ")
	args := []any{modelID, openAITextEmbeddingDim}
	for index, row := range rows {
		args = append(args, row.DocumentDescriptionID, row.Text, embeddings[index])
	}
	if err := db.WithContext(ctx).Exec(fmt.Sprintf(`
		INSERT INTO document_description_embeddings
			(document_description_id, model_id, embedding_dim, embedding)
		SELECT dd.id, ?::uuid, ?::int, embedded.vector::vector
		FROM (VALUES %s) embedded (id, text, vector)
		INNER JOIN document_descriptions dd
			ON dd.id = embedded.id AND dd.text = embedded.text
		ORDER BY dd.id
		FOR SHARE OF dd
		ON CONFLICT (document_description_id, model_id, embedding_dim)
			DO UPDATE SET embedding = EXCLUDED.embedding, updated_at = now()
	`, values), args...).Error; err != nil {
		return fmt.Errorf("failed to save OpenAI description embeddings: %w", err)
	}
	return nil
}
