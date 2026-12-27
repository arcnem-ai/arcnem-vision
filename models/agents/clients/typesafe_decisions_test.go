package clients

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/arcnem-ai/arcnem-vision/models/agents/enums"
)

const (
	testJevModel  = "jev-1.16.0"
	testJevConfig = `{"decision_adapter":"typesafe_systemone"}`
	testJevReply  = `{
		"model": "jev-1.16.0",
		"answers": {
			"sharp": {"type": "noul", "noul": 0.93},
			"doc_type": {"type": "choice", "choice": "receipt", "confidence": 0.7, "probabilities": {"invoice": 0.12, "receipt": 0.88}},
			"legibility": {"type": "score", "score": 0.8, "confidence": 0.6, "legend": {"0": "low", "1": "high"}, "probabilities": {"0": 0.2, "1": 0.8}}
		},
		"usage": {"input_tokens": 120, "output_tokens": 12}
	}`
)

type sentJevRequest struct {
	header http.Header
	raw    string
	body   struct {
		Model     string                     `json:"model"`
		State     map[string]any             `json:"state"`
		Questions map[string]json.RawMessage `json:"questions"`
		Assets    map[string]typeSafeAsset   `json:"assets"`
	}
}

func newTestJev(t *testing.T, status int, reply string) (Decider, *[]sentJevRequest) {
	t.Helper()
	t.Setenv("TYPESAFE_API_KEY", contractKey)
	sent := &[]sentJevRequest{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/v1/systemone" || r.Header.Get("Authorization") != "Bearer "+contractKey {
			t.Errorf("wrong endpoint or auth: %s %s", r.Method, r.URL.Path)
		}
		raw, _ := io.ReadAll(r.Body)
		request := sentJevRequest{header: r.Header, raw: string(raw)}
		if err := json.Unmarshal(raw, &request.body); err != nil {
			t.Errorf("request is not JSON: %v", err)
		}
		*sent = append(*sent, request)
		w.WriteHeader(status)
		_, _ = io.WriteString(w, reply)
	}))
	t.Cleanup(server.Close)
	decider, err := NewDeciderAt("TYPESAFE", testJevModel, testJevConfig, server.URL)
	if err != nil {
		t.Fatal(err)
	}
	return decider, sent
}

func TestJevQuestionsAndAnswers(t *testing.T) {
	decider, sent := newTestJev(t, http.StatusOK, testJevReply)
	questions := testDecisionQuestions()
	questions[1].Choices[1].Description = "A bill"
	questions[2].Levels[1].Description = "Easy to read"
	result, err := decider.Decide(context.Background(), DecisionRequest{
		Instructions: "Shared context",
		Text:         "private text",
		JSON:         json.RawMessage(`{"total":12}`),
		Questions:    questions,
	})
	if err != nil {
		t.Fatal(err)
	}

	// The order of the choices is the one the person chose, not alphabetical.
	want := `{"model":"jev-1.16.0","state":{"context":"Shared context","text":"private text","data":{"total":12}},"questions":{` +
		`"sharp":{"type":"noul","instructions":"sharp"},` +
		`"doc_type":{"type":"choice","instructions":"kind","criteria":{"receipt":null,"invoice":"A bill"}},` +
		`"legibility":{"type":"score","instructions":"legible","criteria":["low","high: Easy to read"]}}}`
	if got := (*sent)[0].raw; got != want {
		t.Fatalf("request mismatch\n got: %s\nwant: %s", got, want)
	}
	if got := (*sent)[0].header.Get(typeSafeImagesHeader); got != "" {
		t.Fatalf("a request without an image must not turn images on, got %q", got)
	}

	if err := ValidateDecisionResult(questions, result); err != nil {
		t.Fatal(err)
	}
	if result.Model != "jev-1.16.0" || result.Usage != (DecisionUsage{InputTokens: 120}) {
		t.Fatalf("unexpected model or usage: %#v", result)
	}
	answers := map[string]DecisionAnswer{}
	for _, answer := range result.Answers {
		answers[answer.Name] = answer
	}
	if a := answers["sharp"]; *a.Probability != 0.93 || a.Confidence != nil || a.Probabilities != nil {
		t.Fatalf("a noul has a probability and nothing else, got %#v", a)
	}
	if a := answers["doc_type"]; a.Choice != "receipt" || *a.Confidence != 0.7 || len(a.Probabilities) != 2 || a.Probabilities[0] != (DecisionProbability{"receipt", 0.88}) || a.Probabilities[1] != (DecisionProbability{"invoice", 0.12}) {
		t.Fatalf("unexpected choice answer %#v", a)
	}
	if a := answers["legibility"]; *a.Score != 0.8 || *a.Confidence != 0.6 || len(a.Probabilities) != 2 || a.Probabilities[1] != (DecisionProbability{"high", 0.8}) {
		t.Fatalf("unexpected score answer %#v", a)
	}
}

func TestJevKeepsAMissingConfidenceMissing(t *testing.T) {
	decider, _ := newTestJev(t, http.StatusOK, `{"model":"jev-1.16.0","answers":{
		"doc_type":{"type":"choice","choice":"receipt","confidence":null,"probabilities":{"receipt":0.9,"invoice":0.1}}},"usage":{"input_tokens":1}}`)
	questions := testDecisionQuestions()[1:2]
	result, err := decider.Decide(context.Background(), DecisionRequest{Text: "x", Questions: questions})
	if err != nil {
		t.Fatal(err)
	}
	if err := ValidateDecisionResult(questions, result); err != nil || result.Answers[0].Confidence != nil {
		t.Fatalf("confidence must stay empty: %#v, %v", result.Answers[0], err)
	}
}

func TestJevRejectsAnswersThatDoNotFit(t *testing.T) {
	for name, tc := range map[string]struct{ answers, want string }{
		"box answer":         {`{"sharp":{"type":"box","box":{"top":0},"confidence":null}}`, "unknown answer type"},
		"foreign option":     {`{"doc_type":{"type":"choice","choice":"receipt","probabilities":{"menu":1}}}`, "does not belong"},
		"foreign level":      {`{"legibility":{"type":"score","score":1,"probabilities":{"7":1}}}`, "does not belong"},
		"wrong type":         {`{"sharp":{"type":"score","score":1,"probabilities":{"0":1}}}`, `got an answer of type "score"`},
		"unknown question":   {`{"other":{"type":"noul","noul":0.5}}`, `unknown question "other"`},
		"missing question":   {`{"sharp":{"type":"noul","noul":0.5}}`, `"doc_type" (choice) has no answer`},
		"noul without value": {`{"sharp":{"type":"noul"}}`, "has no probability"},
	} {
		t.Run(name, func(t *testing.T) {
			decider, _ := newTestJev(t, http.StatusOK, `{"model":"jev-1.16.0","answers":`+tc.answers+`}`)
			questions := testDecisionQuestions()
			result, err := decider.Decide(context.Background(), DecisionRequest{Text: "x", Questions: questions})
			if err == nil {
				err = ValidateDecisionResult(questions, result)
			}
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("got %v, want %q", err, tc.want)
			}
		})
	}
}

func dataURL(mediaType string, data []byte) string {
	return "data:" + mediaType + ";base64," + base64.StdEncoding.EncodeToString(data)
}

func encodeTestImage(t *testing.T, format string, width int, height int) []byte {
	t.Helper()
	var out bytes.Buffer
	var err error
	if format == "gif" {
		err = gif.Encode(&out, image.NewGray(image.Rect(0, 0, width, height)), nil)
	} else {
		err = jpeg.Encode(&out, image.NewGray(image.Rect(0, 0, width, height)), nil)
	}
	if err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func TestJevImages(t *testing.T) {
	// EXIF orientation 6: the camera was turned, so the picture is 300x600.
	turned := encodeTestImage(t, "jpeg", 600, 300)
	exif := "\xFF\xE1\x00\x22Exif\x00\x00MM\x00\x2A\x00\x00\x00\x08\x00\x01\x01\x12\x00\x03\x00\x00\x00\x01\x00\x06\x00\x00\x00\x00\x00\x00"
	turned = append([]byte("\xFF\xD8"+exif), turned[2:]...)

	for name, tc := range map[string]struct {
		dataURL       string
		format        string
		width, height int
	}{
		"smallest":          {pngDataURL(t, 280, 280), "png", 280, 280},
		"largest":           {pngDataURL(t, 1568, 1568), "png", 1568, 1568},
		"jpeg":              {dataURL("image/jpeg", encodeTestImage(t, "jpeg", 400, 300)), "jpeg", 400, 300},
		"too large":         {pngDataURL(t, 3136, 1568), "jpeg", 1568, 784},
		"one side too long": {pngDataURL(t, 1569, 400), "jpeg", 1568, 399},
		"gif":               {dataURL("image/gif", encodeTestImage(t, "gif", 400, 300)), "jpeg", 400, 300},
		"wrong media type":  {strings.Replace(pngDataURL(t, 300, 300), "image/png", "image/jpeg", 1), "png", 300, 300},
		"turned photo":      {dataURL("image/jpeg", turned), "jpeg", 300, 600},
	} {
		t.Run(name, func(t *testing.T) {
			decider, sent := newTestJev(t, http.StatusOK, testJevReply)
			questions := testDecisionQuestions()
			result, err := decider.Decide(context.Background(), DecisionRequest{ImageDataURL: tc.dataURL, Questions: questions})
			if err != nil {
				t.Fatal(err)
			}
			if err := ValidateDecisionResult(questions, result); err != nil {
				t.Fatal(err)
			}
			request := (*sent)[0]
			if request.header.Get("TypeSafe-Danger-Zone-Images") != "true" {
				t.Fatal("the images header is missing")
			}
			reference, _ := request.body.State["image"].(string)
			asset, ok := request.body.Assets[reference]
			if !ok || len(request.body.Assets) != 1 || asset.Type != "image" || asset.Format != tc.format {
				t.Fatalf("state does not refer to one %s asset: %v, %q", tc.format, request.body.State, asset.Format)
			}
			data, err := base64.StdEncoding.DecodeString(asset.DataBase64)
			if err != nil {
				t.Fatal(err)
			}
			config, format, err := image.DecodeConfig(bytes.NewReader(data))
			if err != nil || format != tc.format || config.Width != tc.width || config.Height != tc.height {
				t.Fatalf("sent %s %dx%d (%v), want %s %dx%d", format, config.Width, config.Height, err, tc.format, tc.width, tc.height)
			}
		})
	}
}

func TestJevSeesTransparencyAsWhite(t *testing.T) {
	var empty bytes.Buffer
	if err := gif.Encode(&empty, image.NewPaletted(image.Rect(0, 0, 300, 300), color.Palette{color.Transparent, color.Black}), nil); err != nil {
		t.Fatal(err)
	}
	var large bytes.Buffer
	if err := png.Encode(&large, image.NewNRGBA(image.Rect(0, 0, 2000, 1000))); err != nil {
		t.Fatal(err)
	}
	for mediaType, data := range map[string][]byte{"image/gif": empty.Bytes(), "image/png": large.Bytes()} {
		asset, err := typeSafeImage(dataURL(mediaType, data))
		if err != nil {
			t.Fatal(err)
		}
		sent, err := base64.StdEncoding.DecodeString(asset.DataBase64)
		if err != nil {
			t.Fatal(err)
		}
		img, format, err := image.Decode(bytes.NewReader(sent))
		if err != nil || format != "jpeg" {
			t.Fatalf("%s was sent as %q (%v)", mediaType, format, err)
		}
		if r, g, b, _ := img.At(100, 100).RGBA(); min(r, g, b) < 0xF000 {
			t.Fatalf("%s: a transparent pixel was sent as %x %x %x", mediaType, r, g, b)
		}
	}
}

// The log line is the only place that says why a provider refused a request.
func TestDeciderLogsTheErrorCode(t *testing.T) {
	for _, tc := range []struct{ provider, model, config, keySetting, body, want string }{
		{enums.ModelProviderOpenAI, "gpt-6-luna", `{"decision_adapter":"openai_decisions"}`, "OPENAI_API_KEY",
			`{"error":{"code":"invalid_image","message":"private text"}}`, ` status="400" code="invalid_image" `},
		{enums.ModelProviderTypeSafe, testJevModel, testJevConfig, "TYPESAFE_API_KEY",
			`{"detail":{"code":"max_tokens_exceeded","message":"private text"}}`, ` status="400" code="max_tokens_exceeded" `},
		{enums.ModelProviderGoogle, testGeminiDecider, testGeminiDeciderConfig, "GEMINI_API_KEY",
			`{"error":{"code":"invalid_request","message":"private text"}}`, ` status="400" code="invalid_request" `},
	} {
		t.Run(tc.provider, func(t *testing.T) {
			t.Setenv(tc.keySetting, contractKey)
			logs := captureLogs(t)
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(http.StatusBadRequest)
				_, _ = io.WriteString(w, tc.body)
			}))
			defer server.Close()
			decider, err := NewDeciderAt(tc.provider, tc.model, tc.config, server.URL)
			if err != nil {
				t.Fatal(err)
			}
			_, err = WithDeciderRetry(decider, "gate", tc.provider, tc.model).Decide(context.Background(), DecisionRequest{Text: "x", Questions: testDecisionQuestions()})
			if err == nil || err.Error() != "provider request failed (status=400)" {
				t.Fatalf("got %v", err)
			}
			if !strings.Contains(logs.String(), tc.want) || strings.Contains(logs.String(), "private") {
				t.Fatalf("want %s without content in the log: %s", tc.want, logs)
			}
		})
	}
}

func TestJevInputOutsideTheLimits(t *testing.T) {
	for name, tc := range map[string]struct {
		request DecisionRequest
		want    string
	}{
		"too small":       {DecisionRequest{ImageDataURL: pngDataURL(t, 640, 279)}, "decision input cannot be sent: the image is 640x279 pixels, and Jev needs at least 280 pixels on each side"},
		"too narrow":      {DecisionRequest{ImageDataURL: pngDataURL(t, 4000, 400)}, "decision input cannot be sent: the image is 4000x400 pixels, too long and narrow for Jev: scaled down to 1568 pixels, its short side is under 280"},
		"not an image":    {DecisionRequest{ImageDataURL: dataURL("image/png", []byte("private text"))}, "decision input cannot be sent: the image is not a PNG, JPEG or GIF that can be read"},
		"webp":            {DecisionRequest{ImageDataURL: dataURL("image/webp", []byte("RIFF\x1a\x00\x00\x00WEBPVP8L"))}, "decision input cannot be sent: the image is not a PNG, JPEG or GIF that can be read"},
		"image by url":    {DecisionRequest{ImageDataURL: "https://example.com/private.png"}, "decision input cannot be sent: Jev images must be base64 data URLs"},
		"request too big": {DecisionRequest{Text: strings.Repeat("a", typeSafeMaxBodyBytes)}, "decision input cannot be sent: the request is over Jev's limit of 32 MiB"},
	} {
		t.Run(name, func(t *testing.T) {
			decider, sent := newTestJev(t, http.StatusOK, testJevReply)
			tc.request.Questions = testDecisionQuestions()
			// The message must survive the wrapper that hides other errors.
			_, err := WithDeciderRetry(decider, "gate", "TYPESAFE", testJevModel).Decide(context.Background(), tc.request)
			if err == nil || err.Error() != tc.want {
				t.Fatalf("got %v\nwant %s", err, tc.want)
			}
			if len(*sent) != 0 {
				t.Fatal("nothing must be sent")
			}
		})
	}
}

func TestJevErrorCodesNeverHoldContent(t *testing.T) {
	for body, want := range map[string]string{
		`{"detail":"max_tokens_exceeded"}`:                                              "max_tokens_exceeded",
		`{"detail":{"code":"max_tokens_exceeded","message":"private text"}}`:            "max_tokens_exceeded",
		`{"detail":[{"loc":["body"],"msg":"private","type":"missing","input":"priv"}]}`: "missing",
		`{"detail":"The value private text is wrong"}`:                                  "",
		`{"detail":[]}`: "",
		`{}`:            "",
		`<html>private`: "",
	} {
		decider, _ := newTestJev(t, http.StatusBadRequest, body)
		_, err := decider.Decide(context.Background(), DecisionRequest{Text: "x", Questions: testDecisionQuestions()})
		var apiErr *DecisionAPIError
		if !errors.As(err, &apiErr) || apiErr.HTTPStatusCode != 400 || apiErr.Code != want {
			t.Fatalf("%s: got %v, want code %q", body, err, want)
		}
	}
}

// Every decision provider must pass the same failure contract.
func TestDeciderContractFailures(t *testing.T) {
	const errorBody = `{"error":{"message":"private body test-secret-key"},"detail":"private body test-secret-key"}`
	for _, provider := range []struct{ name, model, config, keySetting string }{
		{enums.ModelProviderOpenAI, "gpt-6-luna", `{"decision_adapter":"openai_decisions"}`, "OPENAI_API_KEY"},
		{enums.ModelProviderTypeSafe, testJevModel, testJevConfig, "TYPESAFE_API_KEY"},
		{enums.ModelProviderGoogle, testGeminiDecider, testGeminiDeciderConfig, "GEMINI_API_KEY"},
	} {
		t.Run(provider.name, func(t *testing.T) {
			t.Setenv(provider.keySetting, contractKey)
			request := DecisionRequest{Text: "private text", Questions: testDecisionQuestions()}
			for _, tc := range []struct {
				name   string
				status int
				calls  int
				want   string
			}{
				{"bad_request", 400, 1, "provider request failed (status=400)"},
				{"wrong_key", 401, 1, "provider request failed (status=401): the provider refused the key in " + provider.keySetting},
				{"rate_limit", 429, providerRetry.Attempts, "provider request failed (status=429)"},
				{"unavailable", 503, providerRetry.Attempts, "provider request failed (status=503)"},
				{"overloaded", 529, providerRetry.Attempts, "provider request failed (status=529)"},
				{"not_json", 200, 1, "decision response could not be read: response body is not valid JSON"},
			} {
				t.Run(tc.name, func(t *testing.T) {
					logs := captureLogs(t)
					calls := 0
					server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
						calls++
						w.WriteHeader(tc.status)
						if tc.status == http.StatusOK {
							_, _ = io.WriteString(w, "private")
							return
						}
						_, _ = io.WriteString(w, errorBody)
					}))
					defer server.Close()
					decider, err := NewDeciderAt(provider.name, provider.model, provider.config, server.URL)
					if err != nil {
						t.Fatal(err)
					}
					_, err = WithDeciderRetry(decider, "gate", provider.name, provider.model).Decide(context.Background(), request)
					if err == nil || err.Error() != tc.want || calls != tc.calls {
						t.Fatalf("got %v after %d calls, want %q after %d", err, calls, tc.want, tc.calls)
					}
					if strings.Contains(logs.String(), "private") || strings.Contains(logs.String(), contractKey) {
						t.Fatalf("log leaked content: %s", logs)
					}
				})
			}
			t.Run("service_away", func(t *testing.T) {
				logs := captureLogs(t)
				server := httptest.NewServer(http.NotFoundHandler())
				url := server.URL
				server.Close()
				decider, err := NewDeciderAt(provider.name, provider.model, provider.config, url)
				if err != nil {
					t.Fatal(err)
				}
				_, err = WithDeciderRetry(decider, "gate", provider.name, provider.model).Decide(context.Background(), request)
				if err == nil || err.Error() != "provider request failed (status=transport_error)" || strings.Count(logs.String(), "attempt=") != providerRetry.Attempts {
					t.Fatalf("got %v, log: %s", err, logs)
				}
			})
			t.Run("missing_key", func(t *testing.T) {
				t.Setenv(provider.keySetting, "")
				if _, err := NewDecider(provider.name, provider.model, provider.config); err == nil || err.Error() != provider.keySetting+" not set" {
					t.Fatalf("got %v", err)
				}
			})
		})
	}
}

func TestJevIsNoChatModel(t *testing.T) {
	t.Setenv("TYPESAFE_API_KEY", contractKey)
	if _, err := NewModelClient("TYPESAFE", testJevModel); err == nil {
		t.Fatal("Jev must not run worker or supervisor nodes")
	}
}
