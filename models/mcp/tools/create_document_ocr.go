package tools

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	dbclient "github.com/arcnem-ai/arcnem-vision/models/db/client"
	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/arcnem-ai/arcnem-vision/models/mcp/inference"
	shareds3 "github.com/arcnem-ai/arcnem-vision/models/shared/s3"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func RegisterCreateDocumentOCR(server *mcp.Server) error {
	db, err := dbclient.NewPGClient()
	if err != nil {
		return err
	}
	s3Client, err := shareds3.NewS3Client(context.Background())
	if err != nil {
		return err
	}

	mcp.AddTool(server, &mcp.Tool{
		Name:        "create_document_ocr",
		Description: "Generate OCR text with a versioned model, normalize the result, and persist it for a document.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, input CreateDocumentOCRInput) (*mcp.CallToolResult, CreateDocumentOCROutput, error) {
		startedAt := time.Now()

		model, err := findModelByIdentity(
			db,
			input.ModelProvider,
			input.ModelName,
			input.ModelVersion,
			"ocr",
		)
		if err != nil {
			return nil, CreateDocumentOCROutput{}, err
		}
		reader, err := inference.NewTextReader(model)
		if err != nil {
			return nil, CreateDocumentOCROutput{}, err
		}

		sourceDocument, err := findDocument(ctx, db, input.DocumentID)
		if err != nil {
			return nil, CreateDocumentOCROutput{}, err
		}

		key := idempotencyKey(req)
		record, err := findStoredOCR(db, input.DocumentID, key)
		if err != nil {
			return nil, CreateDocumentOCROutput{}, err
		}
		if record == nil {
			image, err := prepareDocumentImage(ctx, s3Client, sourceDocument, input.DocumentID+"-ocr")
			if err != nil {
				return nil, CreateDocumentOCROutput{}, imageToolError("ocr", input.DocumentID, model, startedAt, err)
			}
			reading, info, err := reader.ReadText(ctx, image, input.InputParams)
			recordModelCall(ctx, db, req, model, input.DocumentID, info, err)
			if err != nil {
				return nil, CreateDocumentOCROutput{}, imageToolError("ocr", input.DocumentID, model, startedAt, err)
			}

			inputJSON, err := marshalJSON(reading.Input)
			if err != nil {
				return nil, CreateDocumentOCROutput{}, fmt.Errorf("failed to marshal ocr input: %w", err)
			}
			resultJSON, err := marshalJSON(reading.Raw)
			if err != nil {
				return nil, CreateDocumentOCROutput{}, fmt.Errorf("failed to marshal ocr result: %w", err)
			}

			record = &dbmodels.DocumentOcrResult{
				DocumentID:      input.DocumentID,
				ModelID:         model.ID,
				Input:           inputJSON,
				Text:            reading.Text,
				Result:          resultJSON,
				Findings:        findingsColumn(reading.Findings, image),
				AgentGraphRunID: runStepOf(req).RunID,
				IdempotencyKey:  key,
			}
			if reading.AvgConfidence != nil {
				value := int32(*reading.AvgConfidence)
				record.AvgConfidence = &value
			}
			if record, err = saveOCR(db, record); err != nil {
				return nil, CreateDocumentOCROutput{}, err
			}
		}

		out, err := ocrOutput(record)
		if err != nil {
			return nil, CreateDocumentOCROutput{}, err
		}

		publishDashboardOCREvent(ctx, *sourceDocument)

		outJSON, _ := json.Marshal(out)
		return &mcp.CallToolResult{
			Content: []mcp.Content{&mcp.TextContent{Text: string(outJSON)}},
		}, out, nil
	})

	return nil
}
