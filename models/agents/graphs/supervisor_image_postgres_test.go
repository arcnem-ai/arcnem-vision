package graphs

import (
	"context"
	"encoding/base64"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"testing"

	"github.com/tmc/langchaingo/llms"
)

// The process dies in a model call after the supervisor has read the photo. The
// next process has only the recorded steps and a newly signed link.
func TestContinuedSupervisorRunGetsItsImageBackPostgres(t *testing.T) {
	for name, tc := range map[string]struct {
		cutOffCall int
		calls      []string
	}{
		"in the member": {2, []string{"router-model", "worker-model", "worker-model", "router-model"}},
		"in the router": {3, []string{"router-model", "worker-model", "router-model", "router-model"}},
	} {
		t.Run(name, func(t *testing.T) {
			tx, runID, dead := resumeTestDatabase(t)

			photo := append([]byte{0xff, 0xd8, 0xff, 0xe0}, "photo"...)
			want := "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(photo)
			var links []string
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				links = append(links, r.URL.RawQuery)
				w.Header().Set("Content-Type", "image/jpeg")
				_, _ = w.Write(photo)
			}))
			defer server.Close()

			var calls []string
			attempt := func(number int) (RunOutcome, error) {
				t.Helper()
				*dead = false
				ctx, cancel := context.WithCancel(context.Background())
				defer cancel()
				runnable, err := buildGraphWithModelFactory(imageSupervisorSnapshot(), nil, func(_ string, modelName string, _ string) (any, error) {
					return &scriptedLLM{generate: func(_ context.Context, messages []llms.MessageContent, _ ...llms.CallOption) (*llms.ContentResponse, error) {
						calls = append(calls, modelName)
						if urls := messageImageURLs(messages); !slices.Equal(urls, []string{want}) {
							t.Errorf("call %d (%s) did not get the photo exactly once: %q", len(calls), modelName, urls)
						}
						if number == 1 && len(calls) == tc.cutOffCall {
							*dead = true
							cancel()
							return nil, ctx.Err()
						}
						switch {
						case modelName == "worker-model":
							return textResponse("Review specialist summary"), nil
						case hasSpecialistReply(messages):
							return toolCallResponse("FINISH"), nil
						default:
							return toolCallResponse("review_worker"), nil
						}
					}}, nil
				}, unexpectedDeciderFactory)
				if err != nil {
					t.Fatal(err)
				}
				state := map[string]any{"temp_url": server.URL + "/bucket/photo.jpg?X-Amz-Signature=" + strconv.Itoa(number)}
				tracker, err := NewRunTrackerWithOptions(tx, "", "org", state, RunTrackerOptions{RunID: runID})
				if err != nil {
					t.Fatal(err)
				}
				return InvokeRun(ctx, runnable, tracker, state)
			}

			if _, err := attempt(1); !errors.Is(err, context.Canceled) {
				t.Fatalf("the first attempt was not cut off: %v", err)
			}
			outcome, err := attempt(2)
			if err != nil || outcome.Status != "completed" {
				t.Fatalf("the continued run: %+v, %v", outcome, err)
			}
			if got := outcome.FinalState["review"]; got != "Review specialist summary" {
				t.Errorf("unexpected review: %#v", got)
			}
			if !slices.Equal(calls, tc.calls) {
				t.Errorf("model calls = %v, want %v", calls, tc.calls)
			}
			if want := []string{"X-Amz-Signature=1", "X-Amz-Signature=2"}; !slices.Equal(links, want) {
				t.Errorf("downloads = %v, want one per process with its own link: %v", links, want)
			}
		})
	}
}
