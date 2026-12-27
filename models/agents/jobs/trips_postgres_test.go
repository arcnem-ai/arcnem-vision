package jobs

import "testing"

// From the upload's event to the finished run. The nodes call no tool.
func TestARunOfThreeNodesMakesFourteenDatabaseTripsPostgres(t *testing.T) {
	l := newLifecycle(t)
	mustExec(t, l.db, `INSERT INTO agent_graph_nodes (node_key, node_type, input_key, output_key, config, agent_graph_id, model_id)
		VALUES ('shorten', 'worker', 'summary', 'short', '{"system_message":"node:shorten","input_mode":"text"}', ?, ?)`, lifecycleGraph, lifecycleModel)
	mustExec(t, l.db, "UPDATE agent_graph_edges SET to_node = 'shorten' WHERE from_node = 'summarize'")
	mustExec(t, l.db, "INSERT INTO agent_graph_edges (from_node, to_node, agent_graph_id) VALUES ('shorten', 'END', ?)", lifecycleGraph)

	made := l.trips.During(func() { l.start("process-document-upload", uploadEvent()).finish(t) })

	runs := l.runs(t)
	if len(runs) != 1 || runs[0].Status != "completed" {
		t.Fatalf("want one completed run, got %+v", runs)
	}
	if steps := l.recordedSteps(t, runs[0].ID); len(steps) != 3 {
		t.Fatalf("want 3 recorded steps, got %q", steps)
	}
	if made > 14 {
		t.Errorf("a run of 3 nodes made %d database trips, want at most 14", made)
	}
}
