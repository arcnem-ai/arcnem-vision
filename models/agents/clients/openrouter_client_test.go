package clients

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/arcnem-ai/arcnem-vision/models/agents/enums"
	"github.com/tmc/langchaingo/llms"
)

type openRouterReply struct {
	status int
	body   string
}

const openRouterText = `{"id":"gen-1","model":"vendor/model-2026","status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"Hello."}]}],"usage":{"input_tokens":3,"output_tokens":2,"cost":0.0015},"openrouter_metadata":{"endpoints":{"available":[{"provider":"Host A","selected":false},{"provider":"Host B","selected":true}]}}}`

func openRouterModel(t *testing.T, replies ...openRouterReply) (llms.Model, *[]map[string]any) {
	t.Helper()
	t.Setenv("OPENROUTER_API_KEY", contractKey)
	requests := &[]map[string]any{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-OpenRouter-Metadata") != "enabled" {
			t.Error("the request must ask which host answered")
		}
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		*requests = append(*requests, body)
		reply := replies[min(len(*requests), len(replies))-1]
		w.WriteHeader(reply.status)
		_, _ = io.WriteString(w, reply.body)
	}))
	t.Cleanup(server.Close)
	client, err := NewModelClientAt(enums.ModelProviderOpenRouter, "vendor/model", server.URL)
	if err != nil {
		t.Fatal(err)
	}
	return WithProviderRetry(client.(llms.Model), "worker", enums.ModelProviderOpenRouter, "vendor/model"), requests
}

func askOpenRouter(ctx context.Context, model llms.Model) (string, error) {
	return llms.GenerateFromSinglePrompt(ctx, model, "Hi")
}

func TestOpenRouterDataPolicy(t *testing.T) {
	for policy, want := range map[string]map[string]any{
		"":      {"zdr": true, "data_collection": "deny", "require_parameters": true},
		"zdr":   {"zdr": true, "data_collection": "deny", "require_parameters": true},
		"deny":  {"data_collection": "deny", "require_parameters": true},
		"allow": {"data_collection": "allow", "require_parameters": true},
	} {
		t.Setenv("OPENROUTER_DATA_POLICY", policy)
		model, requests := openRouterModel(t, openRouterReply{200, openRouterText})
		if _, err := askOpenRouter(context.Background(), model); err != nil {
			t.Fatal(err)
		}
		if got := (*requests)[0]["provider"]; !reflect.DeepEqual(got, want) {
			t.Errorf("policy %q sent %v, want %v", policy, got, want)
		}
	}

	t.Setenv("OPENROUTER_DATA_POLICY", "strict")
	if _, err := newOpenRouterClient("vendor/model", ""); err == nil || err.Error() != "OPENROUTER_DATA_POLICY must be zdr, deny or allow" {
		t.Fatalf("a wrong policy must not be replaced: %v", err)
	}
}

func TestOpenRouterRecordsWhoAnswered(t *testing.T) {
	model, _ := openRouterModel(t, openRouterReply{200, openRouterText})
	ctx := WithModelAnswers(context.Background())
	if _, err := askOpenRouter(ctx, model); err != nil {
		t.Fatal(err)
	}
	cost := 0.0015
	want := []ModelAnswer{{Model: "vendor/model-2026", Host: "Host B", InputTokens: 3, OutputTokens: 2, CostUSD: &cost}}
	if got := ModelAnswers(ctx); !reflect.DeepEqual(got, want) {
		t.Fatalf("unexpected record %+v", got)
	}

	// OpenRouter does not always give a cost or a host. Neither is guessed.
	model, _ = openRouterModel(t, openRouterReply{200, `{"id":"g","status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"Hello."}]}]}`})
	ctx = WithModelAnswers(context.Background())
	if _, err := askOpenRouter(ctx, model); err != nil {
		t.Fatal(err)
	}
	if got := ModelAnswers(ctx); !reflect.DeepEqual(got, []ModelAnswer{{Model: "vendor/model"}}) {
		t.Fatalf("unexpected record %+v", got)
	}
}

func TestOpenRouterErrors(t *testing.T) {
	const private = `"message":"private body test-secret-key"`
	ok := openRouterReply{200, openRouterText}
	for _, tc := range []struct {
		name    string
		replies []openRouterReply
		calls   int
		want    string
	}{
		{"host away then back", []openRouterReply{{502, `{"error":{"code":502,` + private + `}}`}, ok}, 2, ""},
		{"host fails after the status was sent", []openRouterReply{{200, `{"id":"g","status":"failed","error":{"code":"server_error",` + private + `},"error_type":"provider_unavailable"}`}, ok}, 2, ""},
		{"only an error in a 200", []openRouterReply{{200, `{"error":{"code":502,` + private + `}}`}, ok}, 2, ""},
		{"every host stays away", []openRouterReply{{503, `{"error":{"code":503,` + private + `}}`}}, 3, "provider request failed (status=503): the model's hosts are away, or no host follows OPENROUTER_DATA_POLICY=zdr; try again later or choose another model"},
		{"rate limit", []openRouterReply{{429, `{"error":{"code":429,` + private + `}}`}}, 3, "provider request failed (status=429)"},
		{"rate limit in a 200", []openRouterReply{{200, `{"status":"failed","error":{"code":"rate_limit_exceeded",` + private + `},"error_type":"rate_limit_exceeded"}`}}, 3, "provider request failed (status=429)"},
		{"no credit", []openRouterReply{{402, `{"error":{"code":402,` + private + `}}`}}, 1, "provider request failed (status=402): the OpenRouter account of OPENROUTER_API_KEY has no credit left for this request"},
		{"credit held by running requests", []openRouterReply{{402, `{"error":{"code":402,` + private + `,"metadata":{"limit_source":"openrouter_in_flight_budget"}}}`}}, 1, "provider request failed (status=402): too many OpenRouter requests are running for the credit that is left; try again later or add credit"},
		{"key limit", []openRouterReply{{403, `{"error":{"code":403,` + private + `,"metadata":{"limit_source":"openrouter_key_limit"}}}`}}, 1, "provider request failed (status=403): a spending limit on OPENROUTER_API_KEY is used up"},
		{"wrong key", []openRouterReply{{401, `{"error":{"code":401,` + private + `}}`}}, 1, "provider request failed (status=401): the provider refused the key in OPENROUTER_API_KEY"},
		{"no host fits", []openRouterReply{{404, `{"error":{"code":404,` + private + `}}`}}, 1, "provider request failed (status=404): OpenRouter has no host for this model that can do what the request needs and follows OPENROUTER_DATA_POLICY=zdr"},
		{"content filter", []openRouterReply{{403, `{"error":{"code":403,` + private + `,"metadata":{"error_type":"content_policy_violation"}}}`}}, 1, "provider request failed (status=refused)"},
		{"image", []openRouterReply{{400, `{"error":{"code":400,` + private + `,"metadata":{"error_type":"image_too_large"}}}`}}, 1, "provider request failed (status=unsupported_input)"},
		{"cut off", []openRouterReply{{200, `{"id":"g","status":"incomplete","incomplete_details":{"reason":"max_output_tokens"},"output":[]}`}}, 1, "provider request failed (status=incomplete)"},
		{"empty", []openRouterReply{{200, `{"id":"g","status":"completed","output":[]}`}}, 1, "provider request failed (status=invalid_response)"},
		{"not JSON", []openRouterReply{{200, `<html>`}}, 1, "provider request failed (status=invalid_response)"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			model, requests := openRouterModel(t, tc.replies...)
			answer, err := askOpenRouter(context.Background(), model)
			if tc.want == "" {
				if err != nil || answer != "Hello." {
					t.Fatalf("got %q, %v", answer, err)
				}
			} else if err == nil || err.Error() != tc.want {
				t.Fatalf("got error %v, want %q", err, tc.want)
			}
			if len(*requests) != tc.calls {
				t.Fatalf("got %d requests, want %d", len(*requests), tc.calls)
			}
			if err != nil && strings.Contains(err.Error(), "private") {
				t.Fatal("the error repeats the provider's text")
			}
		})
	}
}
