package tools

import (
	"context"
	"encoding/json"

	dbclient "github.com/arcnem-ai/arcnem-vision/models/db/client"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func RegisterFindSimilarDescriptions(server *mcp.Server) error {
	db, err := dbclient.NewPGClient()
	if err != nil {
		return err
	}

	mcp.AddTool(server, &mcp.Tool{
		Name:        "find_similar_descriptions",
		Description: "Find document descriptions with similar embeddings of one model using cosine distance. Uses CLIP unless a model is given.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, input FindSimilarDescriptionsInput) (*mcp.CallToolResult, FindSimilarOutput, error) {
		if _, err := findDescriptionDocument(ctx, db, input.DocumentDescriptionID); err != nil {
			return nil, FindSimilarOutput{}, err
		}
		model, err := findEmbeddingModel(db.WithContext(ctx), input.EmbeddingModelInput)
		if err != nil {
			return nil, FindSimilarOutput{}, err
		}
		results, err := runFindSimilarEmbeddings(
			ctx,
			db,
			model,
			"document_description_embeddings",
			"document_description_id",
			input.DocumentDescriptionID,
			defaultFindSimilarLimit,
		)
		if err != nil {
			return nil, FindSimilarOutput{}, err
		}

		out := FindSimilarOutput{Matches: results}
		outJSON, _ := json.Marshal(out)
		return &mcp.CallToolResult{
			Content: []mcp.Content{&mcp.TextContent{Text: string(outJSON)}},
		}, out, nil
	})

	return nil
}
