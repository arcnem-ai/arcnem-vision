package tools

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	dbclient "github.com/arcnem-ai/arcnem-vision/models/db/client"
	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/arcnem-ai/arcnem-vision/models/mcp/inference"
	shareds3 "github.com/arcnem-ai/arcnem-vision/models/shared/s3"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"gorm.io/gorm"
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

		key := idempotencyKey(req)
		record, err := findStoredSegmentation(db, input.DocumentID, key)
		if err != nil {
			return nil, CreateDocumentSegmentationOutput{}, err
		}
		if record == nil {
			image, err := inference.PrepareImage(ctx, input.DocumentID+"-segmentation", input.TempURL)
			if err != nil {
				return nil, CreateDocumentSegmentationOutput{}, imageToolError("segmentation", input.DocumentID, model, startedAt, err)
			}
			segmentation, info, err := segmenter.Segment(ctx, image, input.InputParams)
			recordModelCall(ctx, db, req, model, input.DocumentID, info, err)
			if err != nil {
				return nil, CreateDocumentSegmentationOutput{}, imageToolError("segmentation", input.DocumentID, model, startedAt, err)
			}

			inputJSON, err := marshalJSON(segmentation.Input)
			if err != nil {
				return nil, CreateDocumentSegmentationOutput{}, fmt.Errorf("failed to marshal segmentation input: %w", err)
			}
			resultJSON, err := marshalJSON(segmentation.Result)
			if err != nil {
				return nil, CreateDocumentSegmentationOutput{}, fmt.Errorf("failed to marshal segmentation result: %w", err)
			}

			var mask *dbmodels.Document
			if segmentation.Overlay != nil {
				mask, err = uploadMask(ctx, s3Client, sourceDocument, model, segmentation.Overlay)
				if err != nil {
					return nil, CreateDocumentSegmentationOutput{}, err
				}
			}
			record, err = saveSegmentation(db, &dbmodels.DocumentSegmentation{
				SourceDocumentID: input.DocumentID,
				ModelID:          model.ID,
				Input:            inputJSON,
				Result:           resultJSON,
				Findings:         findingsColumn(segmentation.Findings, image),
				AgentGraphRunID:  runStepOf(req).RunID,
				IdempotencyKey:   key,
			}, mask)
			if err != nil {
				return nil, CreateDocumentSegmentationOutput{}, err
			}
		}

		out, err := segmentationOutput(ctx, db, s3Client, record)
		if err != nil {
			return nil, CreateDocumentSegmentationOutput{}, err
		}

		publishDashboardSegmentationEvent(ctx, sourceDocument, out.SegmentedDocumentID)

		return segmentationToolResult(out), out, nil
	})

	return nil
}

// uploadMask stores the picture that the model drew and returns its document,
// which is not in the database yet.
func uploadMask(ctx context.Context, s3Client *shareds3.S3Client, source dbmodels.Document, model *dbmodels.Model, overlay *inference.OverlayImage) (*dbmodels.Document, error) {
	contentType := normalizeDerivedImageContentType(overlay.ContentType, overlay.Data)
	objectKey := buildSegmentedObjectKey(source.ID, model.Provider, model.Name, model.Version, contentType)
	uploaded, err := s3Client.UploadBytes(ctx, source.Bucket, objectKey, overlay.Data, contentType)
	if err != nil {
		return nil, fmt.Errorf("failed to upload segmented image: %w", err)
	}

	etag := uploaded.ETag
	if strings.TrimSpace(etag) == "" {
		etag = fmt.Sprintf("segmentation-%s", source.ID)
	}
	return &dbmodels.Document{
		Bucket:         uploaded.Bucket,
		ObjectKey:      uploaded.Key,
		ContentType:    uploaded.ContentType,
		Etag:           etag,
		SizeBytes:      uploaded.SizeBytes,
		LastModifiedAt: uploaded.LastModifiedAt,
		Visibility:     source.Visibility,
		OrganizationID: source.OrganizationID,
		ProjectID:      source.ProjectID,
		APIKeyID:       source.APIKeyID,
	}, nil
}

// segmentationOutput describes a stored segmentation, with a new link to its mask.
func segmentationOutput(ctx context.Context, db *gorm.DB, s3Client *shareds3.S3Client, record *dbmodels.DocumentSegmentation) (CreateDocumentSegmentationOutput, error) {
	out := CreateDocumentSegmentationOutput{SegmentationID: record.ID}
	if err := json.Unmarshal([]byte(record.Result), &out.Result); err != nil {
		return CreateDocumentSegmentationOutput{}, fmt.Errorf("failed to read stored segmentation result: %w", err)
	}
	if record.SegmentedDocumentID == nil {
		return out, nil
	}
	var mask dbmodels.Document
	if err := db.Where("id = ?", *record.SegmentedDocumentID).First(&mask).Error; err != nil {
		return CreateDocumentSegmentationOutput{}, fmt.Errorf("failed to load segmented document: %w", err)
	}
	link, err := s3Client.PresignDownload(ctx, mask.Bucket, mask.ObjectKey, 15*time.Minute)
	if err != nil {
		return CreateDocumentSegmentationOutput{}, fmt.Errorf("failed to presign segmented document: %w", err)
	}
	out.SegmentedDocumentID = mask.ID
	out.SegmentedTempURL = link
	return out, nil
}
