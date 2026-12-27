package tools

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// idempotencyKeyMeta is the _meta field with the name of a call. The agents set
// the same field in models/agents/clients/mcp.go.
const idempotencyKeyMeta = "arcnem-vision/idempotency-key"

// errAlreadyStored means that an overlapping call with the same key stored its
// result first.
var errAlreadyStored = errors.New("the call already has a stored result")

// idempotencyKey returns the key that names a call, or nil when the caller gave
// none. Without a key every call is new work.
func idempotencyKey(req *mcp.CallToolRequest) *string {
	key, _ := req.Params.Meta[idempotencyKeyMeta].(string)
	if key == "" {
		return nil
	}
	return &key
}

// findStored returns the row that an earlier call with the key wrote for the
// document, or nil. documentColumn is the table's link to that document.
func findStored[Row any](db *gorm.DB, documentColumn string, documentID string, key *string) (*Row, error) {
	if key == nil {
		return nil, nil
	}
	var rows []Row
	if err := db.Where(map[string]any{documentColumn: documentID, "idempotency_key": *key}).Limit(1).Find(&rows).Error; err != nil {
		return nil, fmt.Errorf("failed to look for a stored result: %w", err)
	}
	if len(rows) == 0 {
		return nil, nil
	}
	return &rows[0], nil
}

// createOnce inserts a row, or returns errAlreadyStored when its key exists.
func createOnce(db *gorm.DB, row any) error {
	created := db.Clauses(clause.OnConflict{DoNothing: true}).Create(row)
	if created.Error != nil {
		return created.Error
	}
	if created.RowsAffected == 0 {
		return errAlreadyStored
	}
	return nil
}

// saveWithRun saves again without the run when PostgreSQL refuses the row, because
// the caller names the run and it may be unknown or no uuid. A result that a model
// was paid for matters more than its link to a run.
func saveWithRun(runID **string, save func() error) error {
	err := save()
	var refused *pgconn.PgError
	if *runID == nil || !errors.As(err, &refused) {
		return err
	}
	switch refused.Code {
	case "23503", "22P02", "08P01": // no such run, no uuid, a NUL in it
	default:
		return err
	}
	log.Printf("saving a result without its run run_id=%q err=%v", **runID, err)
	*runID = nil
	return save()
}

func findStoredOCR(db *gorm.DB, documentID string, key *string) (*dbmodels.DocumentOcrResult, error) {
	return findStored[dbmodels.DocumentOcrResult](db, "document_id", documentID, key)
}

// saveOCR stores a result once and returns the row that is stored.
func saveOCR(db *gorm.DB, record *dbmodels.DocumentOcrResult) (*dbmodels.DocumentOcrResult, error) {
	err := saveWithRun(&record.AgentGraphRunID, func() error { return createOnce(db, record) })
	if errors.Is(err, errAlreadyStored) {
		if stored, findErr := findStoredOCR(db, record.DocumentID, record.IdempotencyKey); findErr != nil || stored != nil {
			return stored, findErr
		}
	}
	if err != nil {
		return nil, fmt.Errorf("failed to save document ocr result: %w", err)
	}
	return record, nil
}

func ocrOutput(record *dbmodels.DocumentOcrResult) (CreateDocumentOCROutput, error) {
	out := CreateDocumentOCROutput{OCRResultID: record.ID, Text: record.Text}
	if record.AvgConfidence != nil {
		value := int(*record.AvgConfidence)
		out.AvgConfidence = &value
	}
	if err := json.Unmarshal([]byte(record.Result), &out.Result); err != nil {
		return CreateDocumentOCROutput{}, fmt.Errorf("failed to read stored ocr result: %w", err)
	}
	return out, nil
}

func findStoredSegmentation(db *gorm.DB, documentID string, key *string) (*dbmodels.DocumentSegmentation, error) {
	return findStored[dbmodels.DocumentSegmentation](db, "source_document_id", documentID, key)
}

// saveSegmentation stores a segmentation once, together with the document of its
// mask if it has one, and returns the row that is stored. A mask without its
// segmentation would show up as a document that somebody uploaded.
func saveSegmentation(db *gorm.DB, record *dbmodels.DocumentSegmentation, mask *dbmodels.Document) (*dbmodels.DocumentSegmentation, error) {
	err := saveWithRun(&record.AgentGraphRunID, func() error {
		return db.Transaction(func(tx *gorm.DB) error {
			if mask != nil {
				if err := tx.Create(mask).Error; err != nil {
					return fmt.Errorf("failed to create segmented document: %w", err)
				}
				record.SegmentedDocumentID = &mask.ID
			}
			return createOnce(tx, record)
		})
	})
	if errors.Is(err, errAlreadyStored) {
		if stored, findErr := findStoredSegmentation(db, record.SourceDocumentID, record.IdempotencyKey); findErr != nil || stored != nil {
			return stored, findErr
		}
	}
	if err != nil {
		return nil, fmt.Errorf("failed to save document segmentation: %w", err)
	}
	return record, nil
}
