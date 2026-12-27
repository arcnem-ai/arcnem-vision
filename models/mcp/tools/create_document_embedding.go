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
	shareds3 "github.com/arcnem-ai/arcnem-vision/models/shared/s3"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"gorm.io/gorm/clause"
)

func RegisterCreateDocumentEmbedding(server *mcp.Server) error {
	db, err := dbclient.NewPGClient()
	if err != nil {
		return err
	}
	s3Client, err := shareds3.NewS3Client(context.Background())
	if err != nil {
		return err
	}

	mcp.AddTool(server, &mcp.Tool{
		Name:        "create_document_embedding",
		Description: "Generate an embedding for a document image and save it to the database. Uses CLIP unless a model is given.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, input CreateDocumentEmbeddingInput) (*mcp.CallToolResult, CreateDocumentEmbeddingOutput, error) {
		startedAt := time.Now()

		document, err := findDocument(ctx, db, input.DocumentID)
		if err != nil {
			return nil, CreateDocumentEmbeddingOutput{}, err
		}
		model, err := findEmbeddingModel(db.WithContext(ctx), input.EmbeddingModelInput)
		if err != nil {
			return nil, CreateDocumentEmbeddingOutput{}, err
		}

		embedder, err := inference.NewEmbedder(model)
		if err != nil {
			return nil, CreateDocumentEmbeddingOutput{}, err
		}

		image, err := prepareDocumentImage(ctx, s3Client, document, input.DocumentID)
		if err != nil {
			return nil, CreateDocumentEmbeddingOutput{}, imageToolError("embedding", input.DocumentID, model, startedAt, err)
		}
		values, info, err := embedder.EmbedImage(ctx, image)
		var embedding string
		if err == nil {
			embedding, err = embeddingVector(model, values)
		}
		recordModelCall(ctx, db, req, model, input.DocumentID, info, err)
		if err != nil {
			return nil, CreateDocumentEmbeddingOutput{}, imageToolError("embedding", input.DocumentID, model, startedAt, err)
		}
		log.Printf("image embedding success document_id=%s model=%s/%s total_duration_ms=%d", input.DocumentID, model.Provider, model.Name, time.Since(startedAt).Milliseconds())

		record := dbmodels.DocumentEmbedding{
			DocumentID:   input.DocumentID,
			ModelID:      model.ID,
			EmbeddingDim: *model.EmbeddingDim,
			Embedding:    embedding,
		}
		if err := db.Clauses(clause.OnConflict{
			Columns: []clause.Column{
				{Name: "document_id"},
				{Name: "model_id"},
				{Name: "embedding_dim"},
			},
			DoUpdates: clause.AssignmentColumns([]string{"embedding", "updated_at"}),
		}).Create(&record).Error; err != nil {
			return nil, CreateDocumentEmbeddingOutput{}, fmt.Errorf("failed to save embedding: %w", err)
		}

		var saved dbmodels.DocumentEmbedding
		if err := db.Where("document_id = ? AND model_id = ? AND embedding_dim = ?", input.DocumentID, model.ID, *model.EmbeddingDim).
			First(&saved).Error; err != nil {
			return nil, CreateDocumentEmbeddingOutput{}, fmt.Errorf("failed to load saved embedding: %w", err)
		}

		out := CreateDocumentEmbeddingOutput{EmbeddingID: saved.ID}
		outJSON, _ := json.Marshal(out)
		return &mcp.CallToolResult{
			Content: []mcp.Content{&mcp.TextContent{Text: string(outJSON)}},
		}, out, nil
	})

	return nil
}
