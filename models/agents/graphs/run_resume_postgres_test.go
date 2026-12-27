package graphs

import (
	"context"
	"errors"
	"os"
	"slices"
	"strconv"
	"testing"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
	"github.com/arcnem-ai/arcnem-vision/models/shared/realtime"
	"github.com/smallnest/langgraphgo/graph"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// resumeTestDatabase returns a transaction with empty run tables and one queued
// run. After setting dead, nothing more is updated, as when a process has died.
func resumeTestDatabase(t *testing.T) (tx *gorm.DB, runID string, dead *bool) {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set TEST_DATABASE_URL to run the PostgreSQL resume check")
	}
	previousPublisher := publishDashboardEvent
	publishDashboardEvent = func(context.Context, realtime.DashboardEvent) error { return nil }
	t.Cleanup(func() { publishDashboardEvent = previousPublisher })

	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	connection, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = connection.Close() })
	dead = new(bool)
	if err := db.Callback().Update().Before("gorm:update").Register("test:dead", func(tx *gorm.DB) {
		if *dead {
			_ = tx.AddError(errors.New("the process is dead"))
		}
	}); err != nil {
		t.Fatal(err)
	}
	tx = db.Begin()
	if tx.Error != nil {
		t.Fatal(tx.Error)
	}
	t.Cleanup(func() { tx.Rollback() })
	runID = newTestRunID(t, tx)
	for _, sql := range []string{
		`CREATE TEMP TABLE agent_graph_runs (id uuid PRIMARY KEY, status text NOT NULL, running_at timestamp) ON COMMIT DROP`,
		`CREATE TEMP TABLE agent_graph_run_steps (
			id uuid PRIMARY KEY DEFAULT uuidv7(), run_id uuid NOT NULL, node_key text NOT NULL, step_order integer NOT NULL,
			state_delta jsonb, started_at timestamp NOT NULL, finished_at timestamp
		) ON COMMIT DROP`,
		"INSERT INTO agent_graph_runs (id, status) VALUES ('" + runID + "', 'queued')",
	} {
		if err := tx.Exec(sql).Error; err != nil {
			t.Fatal(err)
		}
	}
	return tx, runID, dead
}

// A node in a loop runs three rounds, and the process dies in round 3 of the
// first two attempts. The record of round 1 is damaged after the first attempt.
func TestRepeatedLoopGivesEachRoundItsOwnResultPostgres(t *testing.T) {
	for name, tc := range map[string]struct {
		damage string
		calls  []int
		steps  []int32
	}{
		"nothing lost": {
			"SELECT 1", []int{1, 2, 3, 3, 3}, []int32{1, 2, 3}},
		"result not stored": {
			"UPDATE agent_graph_run_steps SET finished_at = NULL, state_delta = NULL WHERE step_order = 1",
			[]int{1, 2, 3, 1, 2, 3, 3}, []int32{1, 2, 3}},
		"no usable delta": {
			"UPDATE agent_graph_run_steps SET state_delta = NULL WHERE step_order = 1",
			[]int{1, 2, 3, 1, 2, 3, 3}, []int32{1, 2, 3}},
		"looks failed": {
			`UPDATE agent_graph_run_steps SET state_delta = '{"error":"text"}' WHERE step_order = 1`,
			[]int{1, 2, 3, 1, 2, 3, 3}, []int32{1, 2, 3}},
		// The gap in the order stays, so the steps after it are never trusted.
		"row not written": {
			"DELETE FROM agent_graph_run_steps WHERE step_order = 1",
			[]int{1, 2, 3, 1, 2, 3, 1, 2, 3}, []int32{2, 3, 4}},
	} {
		t.Run(name, func(t *testing.T) {
			tx, runID, dead := resumeTestDatabase(t)
			var calls []int
			keys := map[int][]string{}
			attempt := func(dies bool) (RunOutcome, error) {
				t.Helper()
				*dead = false
				ctx, cancel := context.WithCancel(context.Background())
				defer cancel()
				g := graph.NewStateGraph[map[string]any]()
				g.SetSchema(graph.NewMapSchema())
				g.AddNode("work", "work", withRecordedSteps("work", false, func(ctx context.Context, state map[string]any) (map[string]any, error) {
					last, _ := state["round"].(string)
					round, _ := strconv.Atoi(last)
					round++
					calls = append(calls, round)
					keys[round] = append(keys[round], clients.ToolCallKey(ctx, "create_document_ocr", map[string]any{"document_id": "same"}))
					if dies && round == 3 {
						*dead = true
						cancel()
						return nil, ctx.Err()
					}
					return map[string]any{"round": strconv.Itoa(round), "result_" + strconv.Itoa(round): "after round " + last}, nil
				}))
				g.AddConditionalEdge("work", func(_ context.Context, state map[string]any) string {
					if state["round"] == "3" {
						return graph.END
					}
					return "work"
				})
				g.SetEntryPoint("work")
				runnable, err := g.Compile()
				if err != nil {
					t.Fatal(err)
				}
				tracker, err := NewRunTrackerWithOptions(tx, "", "org", nil, RunTrackerOptions{RunID: runID})
				if err != nil {
					t.Fatal(err)
				}
				return InvokeRun(ctx, runnable, tracker, map[string]any{})
			}

			if _, err := attempt(true); !errors.Is(err, context.Canceled) {
				t.Fatalf("the first attempt was not cut off: %v", err)
			}
			if err := tx.Exec(tc.damage).Error; err != nil {
				t.Fatal(err)
			}
			if _, err := attempt(true); !errors.Is(err, context.Canceled) {
				t.Fatalf("the second attempt was not cut off: %v", err)
			}
			outcome, err := attempt(false)
			if err != nil || outcome.Status != "completed" {
				t.Fatalf("the last attempt: %+v, %v", outcome, err)
			}

			for key, want := range map[string]string{"result_1": "after round ", "result_2": "after round 1", "result_3": "after round 2"} {
				if outcome.FinalState[key] != want {
					t.Errorf("%s = %v, want %q", key, outcome.FinalState[key], want)
				}
			}
			if !slices.Equal(calls, tc.calls) {
				t.Errorf("paid rounds = %v, want %v", calls, tc.calls)
			}
			// A repeated round names its tool call as before, and no other round does.
			if name != "row not written" {
				named := map[string]bool{}
				for round, attempts := range keys {
					named[attempts[0]] = true
					if attempts[0] == "" || len(slices.Compact(attempts)) != 1 {
						t.Errorf("round %d has the keys %v, want the same one each time", round, attempts)
					}
				}
				if len(named) != 3 {
					t.Errorf("3 rounds have %d different keys", len(named))
				}
			}
			var steps []int32
			if err := tx.Raw("SELECT step_order FROM agent_graph_run_steps WHERE finished_at IS NOT NULL ORDER BY step_order").Scan(&steps).Error; err != nil {
				t.Fatal(err)
			}
			if !slices.Equal(steps, tc.steps) {
				t.Errorf("finished steps = %v, want %v", steps, tc.steps)
			}
		})
	}
}
