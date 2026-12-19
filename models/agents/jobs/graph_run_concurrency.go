package jobs

import (
	"fmt"
	"os"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"github.com/inngest/inngest/pkg/enums"
	"github.com/inngest/inngestgo"
)

// OrgConcurrencyLimitEnv names the required setting for how many graph-run
// steps one organization may execute at the same time.
const OrgConcurrencyLimitEnv = "AGENTS_ORG_CONCURRENCY_LIMIT"

// orgConcurrencyKey is the CEL expression that gives every organization its own
// concurrency budget. With the env scope, process-document-upload and
// workflow-execute share the budget because the key evaluates to the same
// string for the same organization.
var orgConcurrencyKey = `"org:" + event.data.organization_id`

// ReadOrgConcurrencyLimit reads AGENTS_ORG_CONCURRENCY_LIMIT. It has no
// default: a missing or invalid value stops startup.
func ReadOrgConcurrencyLimit() (int, error) {
	raw := strings.TrimSpace(os.Getenv(OrgConcurrencyLimitEnv))
	if raw == "" {
		return 0, fmt.Errorf("%s is required: set it to an integer of 1 or more", OrgConcurrencyLimitEnv)
	}
	limit, err := strconv.Atoi(raw)
	if err != nil {
		return 0, fmt.Errorf("%s must be an integer of 1 or more, got %q", OrgConcurrencyLimitEnv, raw)
	}
	if limit < 1 {
		return 0, fmt.Errorf("%s must be 1 or more, got %d", OrgConcurrencyLimitEnv, limit)
	}
	return limit, nil
}

// graphRunConcurrency is the one concurrency constraint every graph-run
// function registers. It counts executing steps per organization across the
// whole Inngest environment; steps over the limit wait in the queue.
func graphRunConcurrency(limit int) *inngestgo.ConfigConcurrency {
	return &inngestgo.ConfigConcurrency{
		Step: []inngestgo.ConfigStepConcurrency{{
			Limit: limit,
			Key:   &orgConcurrencyKey,
			Scope: enums.ConcurrencyScopeEnv,
		}},
	}
}

// checkEventOrganization rejects an event whose organization is missing or is
// not the organization that owns the document or graph, because that run would
// draw from the wrong concurrency budget.
func checkEventOrganization(eventOrganizationID uuid.UUID, ownerOrganizationID string) error {
	if eventOrganizationID == uuid.Nil {
		return fmt.Errorf("event has no organization_id")
	}
	if eventOrganizationID.String() != strings.ToLower(strings.TrimSpace(ownerOrganizationID)) {
		return fmt.Errorf(
			"event organization %s does not match owner organization %s",
			eventOrganizationID,
			ownerOrganizationID,
		)
	}
	return nil
}
