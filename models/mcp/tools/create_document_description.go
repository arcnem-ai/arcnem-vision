package tools

import (
	"context"
	"encoding/json"
	"fmt"

	dbclient "github.com/arcnem-ai/arcnem-vision/models/db/client"
	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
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
		if _, err := findDocument(ctx, db, input.DocumentID); err != nil {
			return nil, CreateDocumentDescriptionOutput{}, err
		}
		saved, err := createDocumentDescription(ctx, db, input, publishDashboardDescriptionEvent)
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

// createDocumentDescription publishes before it embeds, so that the dashboard
// does not wait for OpenAI.
func createDocumentDescription(
	ctx context.Context,
	db *gorm.DB,
	input CreateDocumentDescriptionInput,
	publish func(ctx context.Context, db *gorm.DB, documentID string),
) (*dbmodels.DocumentDescription, error) {
	saved, err := saveDocumentDescription(ctx, db, input)
	if err != nil {
		return nil, err
	}
	publish(ctx, db, input.DocumentID)
	embedWrittenDescription(ctx, db, saved.ID, saved.Text)
	return saved, nil
}

func saveDocumentDescription(
	ctx context.Context,
	db *gorm.DB,
	input CreateDocumentDescriptionInput,
) (*dbmodels.DocumentDescription, error) {
	model, err := findModelByIdentity(db, input.ModelProvider, input.ModelName, input.ModelVersion, "chat")
	if err != nil {
		return nil, err
	}

	var saved dbmodels.DocumentDescription
	err = db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		record := dbmodels.DocumentDescription{
			DocumentID: input.DocumentID,
			ModelID:    model.ID,
			Text:       input.Text,
		}
		if err := tx.Clauses(clause.OnConflict{
			Columns: []clause.Column{
				{Name: "document_id"},
				{Name: "model_id"},
			},
			DoUpdates: clause.AssignmentColumns([]string{"text", "updated_at"}),
		}).Create(&record).Error; err != nil {
			return fmt.Errorf("failed to save description: %w", err)
		}
		if err := tx.Where("document_id = ? AND model_id = ?", input.DocumentID, model.ID).First(&saved).Error; err != nil {
			return fmt.Errorf("failed to load saved description: %w", err)
		}
		// A rewritten description must not keep the text vector of the old text.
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
		return nil, err
	}
	return &saved, nil
}
