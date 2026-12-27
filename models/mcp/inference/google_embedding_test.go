package inference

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
	"io"
	"log"
	"net/http"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/arcnem-ai/arcnem-vision/models/shared/providers"
)

const (
	googleTestKey    = "google-secret-key"
	googleTestConfig = `{"embedding_adapter":"google_embedding","price":[{"usd":0.5,"per":"image_token"},{"usd":0.25,"per":"text_token"}]}`
	googleTestAnswer = `{"embedding":{"values":[0.25,-3.5e-07,1]},"usageMetadata":{"promptTokenCount":8}}`
)

func googleTestModel(config string) *dbmodels.Model {
	model := testModel("GOOGLE", "gemini-embedding-2", "embedding", config)
	dimension := int32(3)
	model.EmbeddingDim = &dimension
	return model
}

// fakeGoogle gives each request the next of its answers. The last one stays.
type fakeGoogle struct {
	t        *testing.T
	answers  []func() (int, string, error)
	requests int
	body     string
}

func (f *fakeGoogle) RoundTrip(r *http.Request) (*http.Response, error) {
	if got, want := r.Method+" "+r.URL.String(), "POST https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-2:embedContent"; got != want {
		f.t.Errorf("request %s, want %s", got, want)
	}
	if got := r.Header.Get("x-goog-api-key"); got != googleTestKey {
		f.t.Errorf("the request has the key %q", got)
	}
	body, _ := io.ReadAll(r.Body)
	f.body = string(body)
	f.requests++
	answer := f.answers[0]
	if len(f.answers) > 1 {
		f.answers = f.answers[1:]
	}
	status, text, err := answer()
	if err != nil {
		return nil, err
	}
	header := http.Header{}
	if status == http.StatusFound {
		header.Set("Location", "https://elsewhere.example.com/")
	}
	return &http.Response{StatusCode: status, Header: header, Body: io.NopCloser(strings.NewReader(text)), Request: r}, nil
}

// use runs call with the adapter of the model row against the fake host. It
// returns what was logged.
func (f *fakeGoogle) use(call func(Embedder)) string {
	f.t.Helper()
	f.t.Setenv("GEMINI_API_KEY", " "+googleTestKey+"\n")
	real := http.DefaultTransport
	http.DefaultTransport = f
	defer func() { http.DefaultTransport = real }()
	var logged bytes.Buffer
	out := log.Writer()
	log.SetOutput(&logged)
	defer log.SetOutput(out)

	embedder, err := NewEmbedder(googleTestModel(googleTestConfig))
	if err != nil {
		f.t.Fatal(err)
	}
	call(embedder)
	return logged.String()
}

func TestGoogleEmbedsText(t *testing.T) {
	host := &fakeGoogle{t: t, answers: []func() (int, string, error){says(200, googleTestAnswer)}}
	host.use(func(embedder Embedder) {
		values, info, err := embedder.EmbedText(context.Background(), "a red car")
		if err != nil || asJSON(t, values) != "[0.25,-3.5e-7,1]" {
			t.Fatalf("got %v, %v", values, err)
		}
		if info.Attempts != 1 || info.BilledUnit != "text_token" || info.BilledQuantity != 8 || info.CostUSD == nil || *info.CostUSD != 2 {
			t.Errorf("got %+v, want 8 text tokens for $2", info)
		}
	})
	if want := `{"content":{"parts":[{"text":"task: sentence similarity | query: a red car"}]},"output_dimensionality":3}`; host.body != want {
		t.Errorf("sent\n%s\nwant\n%s", host.body, want)
	}
}

// Google reads JPEG and PNG only, so another format is sent as a JPEG.
func TestGoogleEmbedsAnImage(t *testing.T) {
	picture := image.NewPaletted(image.Rect(0, 0, 8, 6), color.Palette{color.Black})
	var asJPEG, asGIF bytes.Buffer
	if err := errors.Join(jpeg.Encode(&asJPEG, picture, nil), gif.Encode(&asGIF, picture, nil)); err != nil {
		t.Fatal(err)
	}
	for name, data := range map[string][]byte{"jpeg": asJPEG.Bytes(), "gif": asGIF.Bytes()} {
		host := &fakeGoogle{t: t, answers: []func() (int, string, error){says(200, googleTestAnswer)}}
		host.use(func(embedder Embedder) {
			// The type in the storage can be wrong.
			_, info, err := embedder.EmbedImage(context.Background(), Image{Name: "doc", Data: data, MIMEType: "image/webp"})
			if err != nil || info.BilledUnit != "image_token" || info.CostUSD == nil || *info.CostUSD != 4 {
				t.Errorf("%s: got %+v, %v", name, info, err)
			}
		})
		var sent struct {
			Content struct {
				Parts []struct {
					Text   *string `json:"text"`
					Inline struct {
						MIMEType string `json:"mime_type"`
						Data     string `json:"data"`
					} `json:"inline_data"`
				} `json:"parts"`
			} `json:"content"`
			Dimensions int `json:"output_dimensionality"`
		}
		if err := json.Unmarshal([]byte(host.body), &sent); err != nil || len(sent.Content.Parts) != 1 || sent.Dimensions != 3 {
			t.Fatalf("%s: sent %s", name, host.body)
		}
		part := sent.Content.Parts[0]
		decoded, _ := base64.StdEncoding.DecodeString(part.Inline.Data)
		if part.Text != nil || part.Inline.MIMEType != "image/jpeg" || http.DetectContentType(decoded) != "image/jpeg" {
			t.Errorf("%s: sent a part of type %s", name, part.Inline.MIMEType)
		}
		if name == "jpeg" && !bytes.Equal(decoded, data) {
			t.Error("a JPEG within the limits was changed")
		}
	}

	host := &fakeGoogle{t: t}
	host.use(func(embedder Embedder) {
		if _, _, err := embedder.EmbedImage(context.Background(), Image{Name: "doc", Data: []byte("no image")}); ErrorCode(err) != codeInvalidInput || host.requests != 0 {
			t.Errorf("got %v after %d requests", err, host.requests)
		}
	})
}

func TestGoogleFailures(t *testing.T) {
	const wrongKey = `{"error":{"code":400,"message":"API key not valid: private","status":"INVALID_ARGUMENT","details":[{"@type":"type.googleapis.com/google.rpc.ErrorInfo","reason":"API_KEY_INVALID"}]}}`
	const limited = `{"error":{"code":429,"message":"private","status":"RESOURCE_EXHAUSTED","details":[{"@type":"type.googleapis.com/google.rpc.RetryInfo","retryDelay":"34.5s"}]}}`
	const longLimit = `{"error":{"code":429,"message":"private","status":"RESOURCE_EXHAUSTED","details":[{"retryDelay":"40000s"}]}}`
	for name, tc := range map[string]struct {
		answers  []func() (int, string, error)
		code     string
		text     string
		reason   string
		requests int
		least    time.Duration
	}{
		"wrong key":          {[]func() (int, string, error){says(400, wrongKey)}, "401", "refused the key in GEMINI_API_KEY", providers.KeyRefused, 1, 0},
		"key without rights": {[]func() (int, string, error){says(403, `{"error":{"status":"PERMISSION_DENIED"}}`)}, "403", "GEMINI_API_KEY", providers.KeyRefused, 1, 0},
		"missing model":      {[]func() (int, string, error){says(404, `{"error":{"status":"NOT_FOUND"}}`)}, "404", "NOT_FOUND", providers.ModelMissing, 1, 0},
		"bad request":        {[]func() (int, string, error){says(400, `{"error":{"message":"private","status":"INVALID_ARGUMENT"}}`)}, "400", "INVALID_ARGUMENT", "", 1, 0},
		"rate limit":         {[]func() (int, string, error){says(429, limited), says(200, googleTestAnswer)}, "", "", "", 2, 34500 * time.Millisecond},
		"used-up quota":      {[]func() (int, string, error){says(429, longLimit)}, "429", "RESOURCE_EXHAUSTED", "", 1, 0},
		"busy":               {[]func() (int, string, error){says(503, `{"error":{"status":"UNAVAILABLE"}}`)}, "503", "UNAVAILABLE", providers.ProviderDown, 3, 0},
		"redirect":           {[]func() (int, string, error){says(302, ``)}, "302", "no details", "", 1, 0},
		"not reached":        {[]func() (int, string, error){breaks(io.ErrUnexpectedEOF)}, codeConnectionFailed, "google request failed", providers.ProviderDown, 1, 0},
		"no JSON":            {[]func() (int, string, error){says(200, `<html>private`)}, codeInvalidAnswer, "known form", "", 1, 0},
		"no vector":          {[]func() (int, string, error){says(200, `{"private":1}`)}, codeInvalidAnswer, "no embedding", "", 1, 0},
	} {
		t.Run(name, func(t *testing.T) {
			host := &fakeGoogle{t: t, answers: tc.answers}
			synctest.Test(t, func(t *testing.T) {
				var info CallInfo
				var err error
				logged := host.use(func(embedder Embedder) { _, info, err = embedder.EmbedText(context.Background(), "a red car") })
				if host.requests != tc.requests || info.Attempts != tc.requests || info.Duration < tc.least {
					t.Errorf("%d requests, %d attempts in %s, want %d", host.requests, info.Attempts, info.Duration, tc.requests)
				}
				if tc.code == "" {
					if err != nil {
						t.Fatal(err)
					}
					return
				}
				if err == nil || ErrorCode(err) != tc.code || !strings.Contains(err.Error(), tc.text) {
					t.Fatalf("got code %s: %v", ErrorCode(err), err)
				}
				reason := ""
				if failure := ProviderFailure(err); failure != nil {
					reason = failure.Reason
				}
				if reason != tc.reason {
					t.Errorf("got reason %q, want %q", reason, tc.reason)
				}
				for _, secret := range []string{googleTestKey, "private", "red car"} {
					if strings.Contains(err.Error()+logged, secret) {
						t.Errorf("%q is in the error or the log: %v %s", secret, err, logged)
					}
				}
			})
		})
	}
}

func TestGoogleModelRowIsChecked(t *testing.T) {
	t.Setenv("GEMINI_API_KEY", "")
	noDimension, otherName := googleTestModel(googleTestConfig), googleTestModel(googleTestConfig)
	noDimension.EmbeddingDim = nil
	otherName.Name = "../files"
	for want, model := range map[string]*dbmodels.Model{
		"GEMINI_API_KEY is not set": googleTestModel(googleTestConfig),
		"no embedding_dim":          noDimension,
		"invalid Google model name": otherName,
		"config of model":           googleTestModel(`{"embedding_adapter":"google_embedding","price":"free"}`),
	} {
		if _, err := NewEmbedder(model); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("got %v, want %q", err, want)
		}
	}
}
