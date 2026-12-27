package tools

import (
	"context"
	"encoding/json"
	"fmt"

	dbclient "github.com/arcnem-ai/arcnem-vision/models/db/client"
	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"gorm.io/gorm"
)

func RegisterCreateDocumentDescription(server *mcp.Server) error {
	db, err := dbclient.NewPGClient()
	if err != nil {
		return err
	}

	mcp.AddTool(server, &mcp.Tool{
		Name:        "create_document_description",
		Description: "Save an LLM-generated text description for a document.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, input CreateDocumentDescriptionInput) (*mcp.CallToolResult, CreateDocumentDescriptionOutput, error) {
		document, err := findDocument(ctx, db, input.DocumentID)
		if err != nil {
			return nil, CreateDocumentDescriptionOutput{}, err
		}
		saved, err := createDocumentDescription(ctx, db, *document, input, publishDashboardDescriptionEvent)
		if err != nil {
			return nil, CreateDocumentDescriptionOutput{}, err
		}

		out := CreateDocumentDescriptionOutput{DescriptionID: saved.ID, Text: saved.Text}
		outJSON, _ := json.Marshal(out)
		return &mcp.CallToolResult{
			Content: []mcp.Content{&mcp.TextContent{Text: string(outJSON)}},
		}, out, nil
	})

	return nil
}

// savedDescription is a stored description and what the steps after it need.
type savedDescription struct {
	ID   string
	Text string
	// SourceDocumentID is the document that this one was cut from, or nil.
	SourceDocumentID *string
	// TextModelID is the model of the text vectors, or nil when it has no row yet.
	TextModelID *string
}

// createDocumentDescription publishes before it embeds, so that the dashboard
// does not wait for OpenAI.
func createDocumentDescription(
	ctx context.Context,
	db *gorm.DB,
	document dbmodels.Document,
	input CreateDocumentDescriptionInput,
	publish func(ctx context.Context, document dbmodels.Document, sourceDocumentID *string),
) (savedDescription, error) {
	saved, err := saveDocumentDescription(ctx, db, document.ID, input)
	if err != nil {
		return savedDescription{}, err
	}
	publish(ctx, document, saved.SourceDocumentID)
	embedWrittenDescription(ctx, db, saved)
	return saved, nil
}

func saveDocumentDescription(
	ctx context.Context,
	db *gorm.DB,
	documentID string,
	input CreateDocumentDescriptionInput,
) (savedDescription, error) {
	model, err := findModelByIdentity(db.WithContext(ctx), input.ModelProvider, input.ModelName, input.ModelVersion, "chat")
	if err != nil {
		return savedDescription{}, err
	}

	var saved savedDescription
	err = db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Raw(`
			INSERT INTO document_descriptions AS dd (document_id, model_id, text)
			VALUES (?, ?, ?)
			ON CONFLICT (document_id, model_id)
				DO UPDATE SET text = EXCLUDED.text, updated_at = now()
			RETURNING dd.id, dd.text, (
				SELECT ds.source_document_id
				FROM document_segmentations ds
				WHERE ds.segmented_document_id = dd.document_id
				ORDER BY ds.created_at DESC
				LIMIT 1
			) AS source_document_id, `+selectTextModelID+` AS text_model_id
		`, documentID, model.ID, input.Text).Scan(&saved).Error; err != nil {
			return fmt.Errorf("failed to save description: %w", err)
		}
		// A rewritten description must not keep the text vector of the old text.
		// This is a statement of its own, because it must see a vector that was
		// saved while the one before waited for the row.
		if err := tx.Exec(`
			DELETE FROM document_description_embeddings dde
			USING models m
			WHERE m.id = dde.model_id
				AND m.provider = ? AND m.name = ? AND m.version = ''
				AND dde.document_description_id = ?
		`, openAITextEmbeddingProvider, openAITextEmbeddingModelName, saved.ID).Error; err != nil {
			return fmt.Errorf("failed to remove the old description embedding: %w", err)
		}
		return nil
	})
	if err != nil {
		return savedDescription{}, err
	}
	return saved, nil
}
