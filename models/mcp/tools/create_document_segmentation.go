package tools

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"strings"
	"time"

	dbclient "github.com/arcnem-ai/arcnem-vision/models/db/client"
	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/arcnem-ai/arcnem-vision/models/mcp/inference"
	shareds3 "github.com/arcnem-ai/arcnem-vision/models/shared/s3"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"gorm.io/gorm"
)

const maskCleanupTimeout = 15 * time.Second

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

		sourceDocument, err := findDocument(ctx, db, input.DocumentID)
		if err != nil {
			return nil, CreateDocumentSegmentationOutput{}, err
		}

		key := idempotencyKey(req)
		record, err := findStoredSegmentation(db, input.DocumentID, key)
		if err != nil {
			return nil, CreateDocumentSegmentationOutput{}, err
		}
		if record == nil {
			image, err := prepareDocumentImage(ctx, s3Client, sourceDocument, input.DocumentID+"-segmentation")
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
				mask, err = uploadMask(ctx, s3Client, *sourceDocument, model, segmentation.Overlay)
				if err != nil {
					return nil, CreateDocumentSegmentationOutput{}, err
				}
			}
			record, err = storeSegmentation(ctx, db, s3Client, &dbmodels.DocumentSegmentation{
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

		publishDashboardSegmentationEvent(ctx, *sourceDocument, out.SegmentedDocumentID)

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

// storeSegmentation saves a segmentation with its mask and returns the row that
// is stored. When that is the row of an overlapping call, or none, the uploaded
// picture of the mask belongs to nothing and is deleted.
func storeSegmentation(ctx context.Context, db *gorm.DB, s3Client *shareds3.S3Client, record *dbmodels.DocumentSegmentation, mask *dbmodels.Document) (*dbmodels.DocumentSegmentation, error) {
	stored, err := saveSegmentation(db, record, mask)
	if mask != nil && stored != record {
		// The caller may be gone already.
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), maskCleanupTimeout)
		defer cancel()
		if cleanupErr := deleteUnsavedMask(ctx, db, s3Client, mask); cleanupErr != nil {
			log.Printf("the picture of an unsaved mask stays in storage: %v", cleanupErr)
		}
	}
	return stored, err
}

// deleteUnsavedMask keeps a picture that a document names. A save can fail for
// the caller, for example with a lost connection, and still be in the database.
func deleteUnsavedMask(ctx context.Context, db *gorm.DB, s3Client *shareds3.S3Client, mask *dbmodels.Document) error {
	var documents int64
	if err := db.WithContext(ctx).Model(&dbmodels.Document{}).
		Where("bucket = ? AND object_key = ?", mask.Bucket, mask.ObjectKey).
		Count(&documents).Error; err != nil {
		return fmt.Errorf("failed to look for the document of key=%s: %w", mask.ObjectKey, err)
	}
	if documents > 0 {
		return nil
	}
	return s3Client.Delete(ctx, mask.Bucket, mask.ObjectKey)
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
