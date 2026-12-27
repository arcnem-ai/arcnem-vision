package tools

import (
	"context"
	"fmt"
	"strings"
	"time"

	dbclient "github.com/arcnem-ai/arcnem-vision/models/db/client"
	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/arcnem-ai/arcnem-vision/models/mcp/inference"
	shareds3 "github.com/arcnem-ai/arcnem-vision/models/shared/s3"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func RegisterCreateDocumentSegmentation(server *mcp.Server) error {
	db, err := dbclient.NewPGClient()
	if err != nil {
		return err
	}
	s3Client, err := shareds3.NewS3Client(context.Background())
	if err != nil {
		return err
	}

	mcp.AddTool(server, &mcp.Tool{
		Name:        "create_document_segmentation",
		Description: "Generate a document segmentation with a versioned model and persist both the result payload and any derived segmented image.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, input CreateDocumentSegmentationInput) (*mcp.CallToolResult, CreateDocumentSegmentationOutput, error) {
		startedAt := time.Now()

		model, err := findModelByIdentity(
			db,
			input.ModelProvider,
			input.ModelName,
			input.ModelVersion,
			"segmentation",
		)
		if err != nil {
			return nil, CreateDocumentSegmentationOutput{}, err
		}
		segmenter, err := inference.NewSegmenter(model)
		if err != nil {
			return nil, CreateDocumentSegmentationOutput{}, err
		}

		var sourceDocument dbmodels.Document
		if err := db.Where("id = ?", input.DocumentID).First(&sourceDocument).Error; err != nil {
			return nil, CreateDocumentSegmentationOutput{}, fmt.Errorf("failed to load source document: %w", err)
		}

		image, err := inference.PrepareImage(ctx, input.DocumentID+"-segmentation", input.TempURL)
		if err != nil {
			return nil, CreateDocumentSegmentationOutput{}, imageToolError("segmentation", input.DocumentID, model, startedAt, err)
		}
		segmentation, err := segmenter.Segment(ctx, image, input.InputParams)
		if err != nil {
			return nil, CreateDocumentSegmentationOutput{}, imageToolError("segmentation", input.DocumentID, model, startedAt, err)
		}

		var segmentedDocumentID string
		var segmentedTempURL string
		if overlay := segmentation.Overlay; overlay != nil {
			derivedContentType := normalizeDerivedImageContentType(overlay.ContentType, overlay.Data)
			objectKey := buildSegmentedObjectKey(
				sourceDocument.ID,
				model.Provider,
				model.Name,
				model.Version,
				derivedContentType,
			)
			uploaded, err := s3Client.UploadBytes(ctx, sourceDocument.Bucket, objectKey, overlay.Data, derivedContentType)
			if err != nil {
				return nil, CreateDocumentSegmentationOutput{}, fmt.Errorf("failed to upload segmented image: %w", err)
			}

			etag := uploaded.ETag
			if strings.TrimSpace(etag) == "" {
				etag = fmt.Sprintf("segmentation-%s", sourceDocument.ID)
			}

			derivedDocument := dbmodels.Document{
				Bucket:         uploaded.Bucket,
				ObjectKey:      uploaded.Key,
				ContentType:    uploaded.ContentType,
				Etag:           etag,
				SizeBytes:      uploaded.SizeBytes,
				LastModifiedAt: uploaded.LastModifiedAt,
				Visibility:     sourceDocument.Visibility,
				OrganizationID: sourceDocument.OrganizationID,
				ProjectID:      sourceDocument.ProjectID,
				APIKeyID:       sourceDocument.APIKeyID,
			}
			if err := db.Create(&derivedDocument).Error; err != nil {
				return nil, CreateDocumentSegmentationOutput{}, fmt.Errorf("failed to create segmented document: %w", err)
			}

			segmentedDocumentID = derivedDocument.ID
			segmentedTempURL, err = s3Client.PresignDownload(ctx, derivedDocument.Bucket, derivedDocument.ObjectKey, 15*time.Minute)
			if err != nil {
				return nil, CreateDocumentSegmentationOutput{}, fmt.Errorf("failed to presign segmented document: %w", err)
			}
		}

		inputJSON, err := marshalJSON(segmentation.Input)
		if err != nil {
			return nil, CreateDocumentSegmentationOutput{}, fmt.Errorf("failed to marshal segmentation input: %w", err)
		}
		resultJSON, err := marshalJSON(segmentation.Result)
		if err != nil {
			return nil, CreateDocumentSegmentationOutput{}, fmt.Errorf("failed to marshal segmentation result: %w", err)
		}

		record := dbmodels.DocumentSegmentation{
			SourceDocumentID: input.DocumentID,
			ModelID:          model.ID,
			Input:            inputJSON,
			Result:           resultJSON,
		}
		if segmentedDocumentID != "" {
			record.SegmentedDocumentID = &segmentedDocumentID
		}
		if err := db.Create(&record).Error; err != nil {
			return nil, CreateDocumentSegmentationOutput{}, fmt.Errorf("failed to save document segmentation: %w", err)
		}

		out := CreateDocumentSegmentationOutput{
			SegmentationID: record.ID,
			Result:         segmentation.Result,
		}
		if segmentedDocumentID != "" {
			out.SegmentedDocumentID = segmentedDocumentID
			out.SegmentedTempURL = segmentedTempURL
		}

		publishDashboardSegmentationEvent(ctx, sourceDocument, segmentedDocumentID)

		return segmentationToolResult(out), out, nil
	})

	return nil
}
