package graphs

import (
	"context"
	"os"
	"testing"

	"github.com/arcnem-ai/arcnem-vision/models/shared/realtime"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

// TEST_DATABASE_URL enables the real PostgreSQL check. A temporary table
// shadows agent_graph_runs only in this rollback transaction.
func TestNewRunTrackerClaimsAcceptedRunPostgres(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set TEST_DATABASE_URL to run the PostgreSQL run claim check")
	}
	previousPublisher := publishDashboardEvent
	var published []realtime.DashboardEvent
	publishDashboardEvent = func(_ context.Context, event realtime.DashboardEvent) error {
		published = append(published, event)
		return nil
	}
	t.Cleanup(func() { publishDashboardEvent = previousPublisher })

	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	connection, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer connection.Close()
	tx := db.Begin()
	if tx.Error != nil {
		t.Fatal(tx.Error)
	}
	defer tx.Rollback()

	const graphID = "019f3333-3333-7333-8333-333333333333"
	for _, statement := range []string{
		"SET LOCAL statement_timeout = '5s'",
		`CREATE TEMP TABLE agent_graph_runs (
			id uuid PRIMARY KEY, agent_graph_id uuid NOT NULL, project_id uuid,
			status text NOT NULL, initial_state jsonb, started_at timestamp NOT NULL DEFAULT '2026-01-01 00:00:00',
			running_at timestamp
		) ON COMMIT DROP`,
		`CREATE TEMP TABLE agent_graph_run_steps (
			id uuid PRIMARY KEY, run_id uuid NOT NULL, node_key text NOT NULL, step_order integer NOT NULL,
			state_delta jsonb, started_at timestamp NOT NULL, finished_at timestamp
		) ON COMMIT DROP`,
	} {
		if err := tx.Exec(statement).Error; err != nil {
			t.Fatal(err)
		}
	}
	newRun := func(status string) string {
		t.Helper()
		id := newTestRunID(t, tx)
		if err := tx.Exec("INSERT INTO agent_graph_runs (id, agent_graph_id, status) VALUES (?, ?, ?)", id, graphID, status).Error; err != nil {
			t.Fatal(err)
		}
		return id
	}
	row := func(runID string) (string, string) {
		t.Helper()
		var values struct {
			Status    string
			StartedAt string
		}
		if err := tx.Raw("SELECT status, started_at::text AS started_at FROM agent_graph_runs WHERE id = ?", runID).Scan(&values).Error; err != nil {
			t.Fatal(err)
		}
		return values.Status, values.StartedAt
	}

	for _, initial := range []string{"queued", "running"} {
		t.Run("claims a "+initial+" run", func(t *testing.T) {
			run := newRun(initial)
			published = nil
			tracker, err := NewRunTrackerWithOptions(tx, graphID, "org", nil, RunTrackerOptions{RunID: run, DocumentID: "document-1"})
			if err != nil {
				t.Fatalf("NewRunTrackerWithOptions: %v", err)
			}
			if tracker.RunID() != run {
				t.Fatalf("tracker run = %s, want %s", tracker.RunID(), run)
			}
			status, startedAt := row(run)
			if status != "running" || startedAt != "2026-01-01 00:00:00" {
				t.Fatalf("status %s started_at %s", status, startedAt)
			}
			if len(published) != 1 || published[0].Reason != realtime.DashboardReasonRunCreated || published[0].RunID != run {
				t.Fatalf("expected one run-created event, got %#v", published)
			}
			if published[0].WorkflowID != graphID || published[0].DocumentID != "document-1" {
				t.Fatalf("the event does not name its workflow and document: %#v", published[0])
			}
		})
	}

	t.Run("refuses a terminal run", func(t *testing.T) {
		run := newRun("completed")
		if _, err := NewRunTrackerWithOptions(tx, graphID, "org", nil, RunTrackerOptions{RunID: run}); err == nil {
			t.Fatal("expected an error for a completed run")
		}
		if status, _ := row(run); status != "completed" {
			t.Fatalf("terminal run changed to %s", status)
		}
	})

	t.Run("refuses a missing run", func(t *testing.T) {
		if _, err := NewRunTrackerWithOptions(tx, graphID, "org", nil, RunTrackerOptions{RunID: newTestRunID(t, tx)}); err == nil {
			t.Fatal("expected an error for a missing run")
		}
	})
}
