package jobs

import (
	"cmp"
	"context"
	"fmt"
	"log"
	"strconv"
	"time"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
	"github.com/arcnem-ai/arcnem-vision/models/agents/graphs"
	"github.com/arcnem-ai/arcnem-vision/models/shared/providers"
	"github.com/arcnem-ai/arcnem-vision/models/shared/realtime"
	"github.com/inngest/inngestgo/step"
	"gorm.io/gorm"
)

const noKnownReason = "unknown"

var (
	claimOnce    = realtime.Claim
	releaseClaim = realtime.Release
)

var outsideTexts = map[string]string{
	providers.KeyRefused:   "A workflow fails: the model provider refuses the key",
	providers.NoCredit:     "A workflow fails: the account at the model provider has no credit or reached its limit",
	providers.ModelMissing: "A workflow fails: the model provider does not offer the model",
	providers.ProviderDown: "A workflow fails: the model provider does not answer",
	noKnownReason:          "A workflow fails every time",
}

// tellOutside sends one Sentry message per workflow, reason and UTC day, for
// people who do not open the dashboard. It never fails the job: the run is
// already saved.
func tellOutside(ctx context.Context, db *gorm.DB, runIDs []string) {
	_, err := step.Run(ctx, "tell-outside", func(ctx context.Context) (any, error) {
		for _, runID := range runIDs {
			if err := tellOutsideOnce(ctx, db, runID, time.Now()); err != nil {
				log.Printf("failing workflow not told run_id=%s err=%v", runID, err)
			}
		}
		return nil, nil
	})
	if err != nil {
		log.Printf("failing workflows not told err=%v", err)
	}
}

func tellOutsideOnce(ctx context.Context, db *gorm.DB, runID string, now time.Time) error {
	sentry, err := clients.NewSentryClient()
	if err != nil || sentry == nil {
		return err
	}
	defer sentry.Close()
	failing, err := graphs.FindFailingWorkflow(ctx, db, runID)
	if err != nil || failing == nil {
		return err
	}
	reason := cmp.Or(failing.Reason, noKnownReason)
	claim := fmt.Sprintf("failing-workflow:%s:%s:%s", now.UTC().Format(time.DateOnly), failing.WorkflowID, reason)
	isFirst, err := claimOnce(ctx, claim, 25*time.Hour)
	if err != nil || !isFirst {
		return err
	}
	// Only IDs and fixed words. The name of a workflow and the text of an error can
	// hold what a person wrote or a picture showed.
	tags := map[string]string{
		"workflow_id":   failing.WorkflowID,
		"reason":        reason,
		"failed_in_row": strconv.Itoa(failing.RunCount),
	}
	if failing.Provider != "" {
		tags["provider"] = failing.Provider
		tags["key_setting"] = failing.KeySetting
	}
	if err := sentry.Send(clients.SentryMessage{
		Text:        outsideTexts[reason],
		Fingerprint: []string{"failing-workflow", failing.WorkflowID, reason},
		Tags:        tags,
	}); err != nil {
		// The next failed run tries again.
		if releaseErr := releaseClaim(ctx, claim); releaseErr != nil {
			log.Printf("claim not released key=%s err=%v", claim, releaseErr)
		}
		return err
	}
	return nil
}
