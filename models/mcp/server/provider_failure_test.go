package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/arcnem-ai/arcnem-vision/models/mcp/inference"
	"github.com/arcnem-ai/arcnem-vision/models/mcp/tools"
	"github.com/arcnem-ai/arcnem-vision/models/shared/providers"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type hostAnswer func(*http.Request) (*http.Response, error)

func (a hostAnswer) RoundTrip(r *http.Request) (*http.Response, error) { return a(r) }

func says(status int, body string) hostAnswer {
	return func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: status, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body))}, nil
	}
}

// The error of an image model reaches a client of the MCP service with its reason.
func TestToolErrorsNameTheReasonOfTheProvider(t *testing.T) {
	t.Setenv("REPLICATE_API_TOKEN", "r8-private")
	segmentation := "segmentation"
	model := &dbmodels.Model{Provider: providers.Replicate, Name: "owner/sam3", Type: &segmentation, Config: `{"segmentation_adapter":"replicate_sam3"}`}
	for name, tc := range map[string]struct {
		host hostAnswer
		want string
	}{
		"refused key":   {says(401, `{}`), providers.KeyRefused},
		"no credit":     {says(402, `{"detail":"Insufficient credit"}`), providers.NoCredit},
		"missing model": {says(404, `{"detail":"Not found"}`), providers.ModelMissing},
		"down":          {says(502, ``), providers.ProviderDown},
		"not reached":   {func(*http.Request) (*http.Response, error) { return nil, errors.New("connection reset") }, providers.ProviderDown},
		"bad input":     {says(422, `{"detail":"prompt is required"}`), ""},
	} {
		t.Run(name, func(t *testing.T) {
			segmenter := func(ctx context.Context) error {
				real := http.DefaultTransport
				http.DefaultTransport = tc.host
				defer func() { http.DefaultTransport = real }()
				segmenter, err := inference.NewSegmenter(model)
				if err != nil {
					return err
				}
				_, _, err = segmenter.Segment(ctx, inference.Image{Name: "doc", Data: []byte("x"), MIMEType: "image/jpeg"}, map[string]any{"text_prompt": "door"})
				return err
			}
			callErr := segmenter(t.Context())
			if callErr == nil {
				t.Fatal("the call did not fail")
			}
			server := mcp.NewServer(&mcp.Implementation{Name: "test", Version: "1"}, nil)
			server.AddReceivingMiddleware(tools.WithProviderFailure)
			mcp.AddTool(server, &mcp.Tool{Name: "segment"}, func(context.Context, *mcp.CallToolRequest, map[string]any) (*mcp.CallToolResult, map[string]any, error) {
				return nil, nil, callErr
			})
			api := httptest.NewServer(newStreamableHTTPHandler(server))
			t.Cleanup(api.Close)
			session, err := mcp.NewClient(&mcp.Implementation{Name: "agents", Version: "1"}, nil).Connect(t.Context(), &mcp.StreamableClientTransport{Endpoint: api.URL}, nil)
			if err != nil {
				t.Fatal(err)
			}
			defer session.Close()
			result, err := session.CallTool(t.Context(), &mcp.CallToolParams{Name: "segment"})
			if err != nil {
				t.Fatal(err)
			}

			encoded, _ := json.Marshal(result.Meta[providers.FailureMeta])
			var got *providers.Failure
			_ = json.Unmarshal(encoded, &got)
			if tc.want == "" {
				if got != nil {
					t.Fatalf("got %+v, want no reason", got)
				}
				return
			}
			want := providers.Failure{Reason: tc.want, Provider: providers.Replicate, KeySetting: "REPLICATE_API_TOKEN"}
			if !result.IsError || got == nil || *got != want {
				t.Fatalf("got %s for %v, want %+v", encoded, callErr, want)
			}
		})
	}
}
