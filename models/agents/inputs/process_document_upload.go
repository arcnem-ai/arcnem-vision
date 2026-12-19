package inputs

import "github.com/google/uuid"

type ProcessDocumentUploadInput struct {
	DocumentID     uuid.UUID  `json:"document_id"`
	OrganizationID uuid.UUID  `json:"organization_id"`
	AgentGraphID   *uuid.UUID `json:"agent_graph_id,omitempty"`
}
