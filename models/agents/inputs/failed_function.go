package inputs

import "github.com/google/uuid"

// FailedFunctionInput is the data of an inngest/function.failed event of a
// graph-run function.
type FailedFunctionInput struct {
	RunID string `json:"run_id"`
	Error struct {
		Message string `json:"message"`
	} `json:"error"`
	Event struct {
		Data struct {
			// ExecutionID is only set for workflow/execute.
			ExecutionID    *uuid.UUID `json:"execution_id"`
			OrganizationID uuid.UUID  `json:"organization_id"`
		} `json:"data"`
	} `json:"event"`
}
