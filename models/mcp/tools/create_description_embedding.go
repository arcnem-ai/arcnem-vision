package tools

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"time"

	dbclient "github.com/arcnem-ai/arcnem-vision/models/db/client"
	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/arcnem-ai/arcnem-vision/models/mcp/inference"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"gorm.io/gorm/clause"
)

func RegisterCreateDescriptionEmbedding(server *mcp.Server) error {
	db, err := dbclient.NewPGClient()
	if err != nil {
		return err
	}

	mcp.AddTool(server, &mcp.Tool{
		Name:        "create_description_embedding",
		Description: "Generate a text embedding for a document description and save it to the database. Uses CLIP unless a model is given.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, input CreateDescriptionEmbeddingInput) (*mcp.CallToolResult, CreateDescriptionEmbeddingOutput, error) {
		startedAt := time.Now()

		document, err := findDescriptionDocument(ctx, db, input.DocumentDescriptionID)
		if err != nil {
			return nil, CreateDescriptionEmbeddingOutput{}, err
		}
		model, err := findEmbeddingModel(db.WithContext(ctx), input.EmbeddingModelInput)
		if err != nil {
			return nil, CreateDescriptionEmbeddingOutput{}, err
		}

		embedder, err := inference.NewEmbedder(model)
		if err != nil {
			return nil, CreateDescriptionEmbeddingOutput{}, err
		}

		usedText := embeddableText(input.Text)
		if usedText == "" {
			return nil, CreateDescriptionEmbeddingOutput{}, fmt.Errorf(
				"embedding failed for document_description_id=%s text_len=%d: normalized text is empty",
				input.DocumentDescriptionID,
				len(input.Text),
			)
		}

		runStartedAt := time.Now()
		values, info, err := embedder.EmbedText(ctx, usedText)
		runDuration := time.Since(runStartedAt)
		var embedding string
		if err == nil {
			embedding, err = embeddingVector(model, values)
		}
		recordModelCall(ctx, db, req, model, document.ID, info, err)
		if err != nil {
			return nil, CreateDescriptionEmbeddingOutput{}, fmt.Errorf(
				"embedding failed for document_description_id=%s model=%s/%s text_len=%d normalized_text_len=%d run_duration_ms=%d total_duration_ms=%d: %w",
				input.DocumentDescriptionID,
				model.Provider,
				model.Name,
				len(input.Text),
				len(usedText),
				runDuration.Milliseconds(),
				time.Since(startedAt).Milliseconds(),
				err,
			)
		}
		if usedText != input.Text {
			log.Printf(
				"embedded text normalized document_description_id=%s original_len=%d used_len=%d",
				input.DocumentDescriptionID,
				len(input.Text),
				len(usedText),
			)
		}
		log.Printf(
			"text embedding success document_description_id=%s model=%s/%s run_duration_ms=%d total_duration_ms=%d",
			input.DocumentDescriptionID,
			model.Provider,
			model.Name,
			runDuration.Milliseconds(),
			time.Since(startedAt).Milliseconds(),
		)

		record := dbmodels.DocumentDescriptionEmbedding{
			DocumentDescriptionID: input.DocumentDescriptionID,
			ModelID:               model.ID,
			EmbeddingDim:          *model.EmbeddingDim,
			Embedding:             embedding,
		}
		if err := db.Clauses(clause.OnConflict{
			Columns: []clause.Column{
				{Name: "document_description_id"},
				{Name: "model_id"},
				{Name: "embedding_dim"},
			},
			DoUpdates: clause.AssignmentColumns([]string{"embedding", "updated_at"}),
		}).Create(&record).Error; err != nil {
			return nil, CreateDescriptionEmbeddingOutput{}, fmt.Errorf("failed to save embedding: %w", err)
		}

		var saved dbmodels.DocumentDescriptionEmbedding
		if err := db.Where("document_description_id = ? AND model_id = ? AND embedding_dim = ?", input.DocumentDescriptionID, model.ID, *model.EmbeddingDim).
			First(&saved).Error; err != nil {
			return nil, CreateDescriptionEmbeddingOutput{}, fmt.Errorf("failed to load saved embedding: %w", err)
		}

		out := CreateDescriptionEmbeddingOutput{EmbeddingID: saved.ID}
		outJSON, _ := json.Marshal(out)
		return &mcp.CallToolResult{
			Content: []mcp.Content{&mcp.TextContent{Text: string(outJSON)}},
		}, out, nil
	})

	return nil
}
