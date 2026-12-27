package graphs

import (
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"testing"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/tmc/langchaingo/llms"
)

func TestANodeOpensOnlyThePicturesOfItsRun(t *testing.T) {
	var opened []string
	storage := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		opened = append(opened, r.URL.Path)
		w.Header().Set("Content-Type", "image/jpeg")
		_, _ = w.Write([]byte{0xff, 0xd8, 0xff, 0xe0})
	}))
	defer storage.Close()
	other := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		t.Errorf("opened %s on another host", r.URL.Path)
	}))
	defer other.Close()
	ctx, link := imageRun(t, storage.URL)

	for name, tc := range map[string]struct {
		mode, input string
		image       bool
		fails       bool
	}{
		"the run's picture":               {"image_url", link, true, false},
		"the run's picture, no mode":      {"", link, true, false},
		"its path on another host":        {"image_url", other.URL + "/bucket/photo.jpg", true, false},
		"another object":                  {"image_url", storage.URL + "/bucket/other.jpg?" + testSignature, false, true},
		"another host":                    {"image_url", other.URL + "/x.png", false, true},
		"no link":                         {"image_url", "photo.jpg", false, true},
		"text that is a link, no mode":    {"", other.URL + "/x.png", false, false},
		"text that looks signed, no mode": {"", other.URL + "/x?" + testSignature, false, false},
	} {
		t.Run(name, func(t *testing.T) {
			opened = nil
			before := scopeReads.Load()
			message, err := buildHumanInputMessage(ctx, tc.input, nodeInputConfig{InputMode: tc.mode}, "Describe.")
			if tc.fails != (err != nil) || (err != nil && !strings.Contains(err.Error(), "not a picture of this run")) {
				t.Fatalf("got error %v", err)
			}
			if reads := scopeReads.Load() - before; reads > 1 {
				t.Errorf("loaded the run's documents %d times for one input, want at most once", reads)
			}
			var want []string
			if tc.image {
				want = []string{"/bucket/photo.jpg"}
			}
			if !slices.Equal(opened, want) || len(messageImageURLs([]llms.MessageContent{message})) != len(want) {
				t.Errorf("opened %q for the message %+v", opened, message)
			}
		})
	}
}

func TestCallerStateLeavesOutWhatOnlyTheRunSets(t *testing.T) {
	given := map[string]any{
		"label": "orbit", "project_id": "p", "temp_url": "http://example.com/x.png", "document_id": "d",
		"document_ids": []any{"d"}, "documents": []any{}, "messages": []any{},
		supervisorNextKey: "worker", supervisorIterationKey: float64(-1000),
	}
	if got := CallerState(given); !reflect.DeepEqual(got, map[string]any{"label": "orbit", "project_id": "p"}) {
		t.Errorf("got %v", got)
	}
	if len(given) != 9 || CallerState(nil) == nil {
		t.Error("the caller's state changed, or no state gave nil")
	}
}

func TestASupervisorHasAtMostTheHighestLimit(t *testing.T) {
	for config, want := range map[string]int{
		`{"members":["a"]}`:                        defaultSupervisorMaxIterations,
		`{"members":["a"],"max_iterations":4}`:     4,
		`{"members":["a"],"max_iterations":10000}`: maxNodeIterations,
	} {
		cfg, err := parseSupervisorConfig(&SnapshotNode{Node: &dbmodels.AgentGraphNode{NodeKey: "s", Config: config}})
		if err != nil || cfg.MaxIterations != want {
			t.Errorf("%s gave %d, %v, want %d", config, cfg.MaxIterations, err, want)
		}
	}
}
