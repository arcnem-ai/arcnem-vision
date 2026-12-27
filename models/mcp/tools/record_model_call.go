package tools

import (
	"context"
	"encoding/json"
	"log"
	"time"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/arcnem-ai/arcnem-vision/models/mcp/inference"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"gorm.io/gorm"
)

const (
	callSucceeded = "succeeded"
	callFailed    = "failed"

	recordTimeout = 10 * time.Second
)

// runStepMeta is the _meta field with the run step that made a call. The agents
// set it in models/agents/clients/mcp.go.
const runStepMeta = "arcnem-vision/run-step"

type runStep struct {
	RunID   *string `json:"run_id"`
	NodeKey *string `json:"node_key"`
	Order   *int32  `json:"step_order"`
}

func runStepOf(req *mcp.CallToolRequest) (step runStep) {
	encoded, err := json.Marshal(req.Params.Meta[runStepMeta])
	if err == nil {
		err = json.Unmarshal(encoded, &step)
	}
	if err != nil {
		log.Printf("the run step of a tool call is not valid: %v", err)
		return runStep{}
	}
	return step
}

// recordModelCall stores what a call of a model took, and callErr if it failed. The
// result matters more than its record, so a record that cannot be stored is only
// logged. It is written even when the caller has gone, because the host may
// still bill the call.
func recordModelCall(ctx context.Context, db *gorm.DB, req *mcp.CallToolRequest, model *dbmodels.Model, documentID string, info inference.CallInfo, callErr error) {
	step := runStepOf(req)
	call := dbmodels.ModelInferenceCall{
		ModelID: model.ID,
		// A model has one row for each job, and its type names the job.
		Job:               *model.Type,
		DocumentID:        nullable(documentID),
		AgentGraphRunID:   step.RunID,
		NodeKey:           step.NodeKey,
		StepOrder:         step.Order,
		Status:            callSucceeded,
		ProviderRequestID: nullable(info.RequestID),
		Attempts:          int32(info.Attempts),
		ColdStart:         info.ColdStart,
		DurationMs:        int32(info.Duration.Milliseconds()),
		BilledUnit:        nullable(info.BilledUnit),
		CostUsd:           info.CostUSD,
	}
	if info.Queue != nil {
		queue := int32(info.Queue.Milliseconds())
		call.QueueMs = &queue
	}
	if info.BilledUnit != "" {
		call.BilledQuantity = &info.BilledQuantity
	}
	if callErr != nil {
		call.Status = callFailed
		call.ErrorCode = nullable(inference.ErrorCode(callErr))
	}

	recordCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), recordTimeout)
	defer cancel()
	if err := db.WithContext(recordCtx).Create(&call).Error; err != nil {
		log.Printf("model call not recorded job=%s model=%s/%s status=%s request_id=%s err=%v",
			call.Job, model.Provider, model.Name, call.Status, info.RequestID, err)
	}
}

// descriptionDocumentID returns the document of a description for the record of a
// call, or "" when it cannot be found.
func descriptionDocumentID(ctx context.Context, db *gorm.DB, descriptionID string) string {
	recordCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), recordTimeout)
	defer cancel()
	var ids []string
	if err := db.WithContext(recordCtx).Raw("SELECT document_id FROM document_descriptions WHERE id = ?", descriptionID).Scan(&ids).Error; err != nil || len(ids) == 0 {
		log.Printf("no document found for the record of a model call document_description_id=%s err=%v", descriptionID, err)
		return ""
	}
	return ids[0]
}

func nullable(value string) *string {
	if value == "" {
		return nil
	}
	return &value
}
