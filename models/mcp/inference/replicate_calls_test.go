package inference

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

const (
	testToken = "r8_secret-token"
	testLink  = "https://api.replicate.com/v1/files/file-1"
)

// fakeReplicate answers uploads and deletes, and gives the other requests the
// next of its answers. The last one stays.
type fakeReplicate struct {
	answers  []func() (int, string, error)
	requests []*http.Request
}

func says(status int, body string) func() (int, string, error) {
	return func() (int, string, error) { return status, body, nil }
}

func breaks(err error) func() (int, string, error) {
	return func() (int, string, error) { return 0, "", err }
}

func (f *fakeReplicate) RoundTrip(r *http.Request) (*http.Response, error) {
	status, body := http.StatusCreated, `{"id":"file-1","urls":{"get":"`+testLink+`"}}`
	switch {
	case r.Method == http.MethodDelete:
		status, body = http.StatusNoContent, ""
	case r.URL.Path != "/v1/files":
		f.requests = append(f.requests, r)
		answer := f.answers[0]
		if len(f.answers) > 1 {
			f.answers = f.answers[1:]
		}
		var err error
		if status, body, err = answer(); err != nil {
			return nil, err
		}
	}
	return &http.Response{StatusCode: status, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
}

func (f *fakeReplicate) count(method string) (count int) {
	for _, r := range f.requests {
		if r.Method == method {
			count++
		}
	}
	return count
}

// readText runs a text model against the fake host in fake time. It returns
// everything that was logged, too.
func (f *fakeReplicate) readText(t *testing.T, ctx context.Context, config string) (*TextReading, CallInfo, error, string) {
	t.Helper()
	t.Setenv("REPLICATE_API_TOKEN", testToken)
	real := http.DefaultTransport
	http.DefaultTransport = f
	defer func() { http.DefaultTransport = real }()
	var logged bytes.Buffer
	out := log.Writer()
	log.SetOutput(&logged)
	defer log.SetOutput(out)

	reader, err := NewTextReader(testModel("REPLICATE", "owner/ocr", "ocr", `{"text_reader_adapter":"replicate_dots_confidence"`+config+`}`))
	if err != nil {
		t.Fatal(err)
	}
	reading, info, err := reader.ReadText(ctx, Image{Name: "doc", Data: []byte("image-bytes"), MIMEType: "image/jpeg"}, nil)
	return reading, info, err, logged.String()
}

const (
	processing = `{"id":"job-1","status":"processing"}`
	succeeded  = `{"id":"job-1","status":"succeeded","created_at":"2026-12-24T03:00:00Z","started_at":"2026-12-24T03:00:03.25Z","metrics":{"predict_time":4},"output":{"text":"Total"}}`
	busy       = `{"detail":"busy with ` + testLink + `"}`
)

func TestCallsAreRepeatedOnlyWhileThatIsSafe(t *testing.T) {
	refused := &net.OpError{Op: "dial", Err: errors.New("connection refused")}
	lost := &net.OpError{Op: "read", Err: errors.New("connection reset by peer")}
	for name, tc := range map[string]struct {
		answers  []func() (int, string, error)
		submits  int
		attempts int
		code     string
		job      string
		least    time.Duration
	}{
		"works at once":                {[]func() (int, string, error){says(201, succeeded)}, 1, 1, "", "job-1", 0},
		"busy once":                    {[]func() (int, string, error){says(503, busy), says(201, succeeded)}, 2, 2, "", "job-1", 2 * time.Second},
		"always busy":                  {[]func() (int, string, error){says(503, busy)}, 3, 3, "503", "", 10 * time.Second},
		"broken twice":                 {[]func() (int, string, error){says(500, "<html>"), says(500, ""), says(201, succeeded)}, 3, 3, "", "job-1", 10 * time.Second},
		"rate limit names a wait":      {[]func() (int, string, error){says(429, `{"detail":"Request was throttled. Your rate limit resets in ~30s."}`), says(201, succeeded)}, 2, 2, "", "job-1", 30 * time.Second},
		"not reached":                  {[]func() (int, string, error){breaks(refused), says(201, succeeded)}, 2, 2, "", "job-1", 2 * time.Second},
		"bad input":                    {[]func() (int, string, error){says(422, busy)}, 1, 1, "422", "", 0},
		"bad key":                      {[]func() (int, string, error){says(401, `{"detail":"`+testToken+`"}`)}, 1, 1, "401", "", 0},
		"may be accepted: lost":        {[]func() (int, string, error){breaks(lost)}, 1, 1, "connection_failed", "", 0},
		"may be accepted: end of file": {[]func() (int, string, error){breaks(io.ErrUnexpectedEOF)}, 1, 1, "connection_failed", "", 0},
		"may be accepted: gateway":     {[]func() (int, string, error){says(502, "")}, 1, 1, "502", "", 0},
		"may be accepted: slow":        {[]func() (int, string, error){says(504, "")}, 1, 1, "504", "", 0},
		"accepted, then status fails":  {[]func() (int, string, error){says(201, processing), says(502, ""), breaks(lost), says(200, succeeded)}, 1, 3, "", "job-1", 10 * time.Second},
		"accepted, status never works": {[]func() (int, string, error){says(201, processing), says(503, busy)}, 1, 3, "503", "job-1", 10 * time.Second},
		"accepted, then unknown":       {[]func() (int, string, error){says(201, processing), says(404, busy)}, 1, 1, "404", "job-1", 0},
		"accepted, unreadable":         {[]func() (int, string, error){says(201, testLink)}, 1, 1, "invalid_answer", "", 0},
		"model fails":                  {[]func() (int, string, error){says(201, `{"id":"job-1","status":"failed","error":"cannot open `+testLink+`"}`)}, 1, 1, "model_failed", "job-1", 0},
		"error that is no text":        {[]func() (int, string, error){says(201, `{"id":"job-1","status":"succeeded","error":{"a":1},"output":{"text":"x"}}`)}, 1, 1, "model_failed", "job-1", 0},
		"stopped at the host":          {[]func() (int, string, error){says(201, `{"id":"job-1","status":"canceled"}`)}, 1, 1, "canceled", "job-1", 0},
		"never started":                {[]func() (int, string, error){says(201, `{"id":"job-1","status":"aborted"}`)}, 1, 1, "timeout", "job-1", 0},
		"no text":                      {[]func() (int, string, error){says(201, `{"id":"job-1","status":"succeeded","output":{}}`)}, 1, 1, "invalid_answer", "job-1", 0},
	} {
		t.Run(name, func(t *testing.T) {
			host := &fakeReplicate{answers: tc.answers}
			synctest.Test(t, func(t *testing.T) {
				reading, info, err, logged := host.readText(t, context.Background(), "")
				if (err == nil) != (tc.code == "") || (reading == nil) != (err != nil) || err != nil && ErrorCode(err) != tc.code {
					t.Fatalf("got %v, %v, want code %q", reading, err, tc.code)
				}
				if got := host.count(http.MethodPost); got != tc.submits {
					t.Errorf("the job was submitted %d times, want %d", got, tc.submits)
				}
				if info.Attempts != tc.attempts || info.RequestID != tc.job {
					t.Errorf("got %d attempts of job %q, want %d of %q", info.Attempts, info.RequestID, tc.attempts, tc.job)
				}
				// Half a second more for each random part of a wait, and the polls.
				if info.Duration < tc.least || info.Duration > tc.least+5*time.Second {
					t.Errorf("took %s, want about %s", info.Duration, tc.least)
				}
				text := logged
				if err != nil {
					text += err.Error()
				}
				for _, secret := range []string{testToken, testLink, "image-bytes", "<html>"} {
					if strings.Contains(text, secret) {
						t.Errorf("an error or a log has %q: %s", secret, text)
					}
				}
			})
		})
	}
}

func TestCallHasATimeLimit(t *testing.T) {
	for name, tc := range map[string]struct {
		config               string
		limit                time.Duration
		prefer, cancelsAfter string
	}{
		"default":         {"", 3 * time.Minute, "wait=60", "180s"},
		"from the config": {`,"timeout_seconds":30`, 30 * time.Second, "wait=25", "30s"},
		"very short":      {`,"timeout_seconds":2`, 2 * time.Second, "wait=1", "5s"},
	} {
		t.Run(name, func(t *testing.T) {
			host := &fakeReplicate{answers: []func() (int, string, error){says(201, processing)}}
			synctest.Test(t, func(t *testing.T) {
				_, info, err, _ := host.readText(t, context.Background(), tc.config)
				if ErrorCode(err) != "timeout" || !errors.Is(err, context.DeadlineExceeded) || info.Duration != tc.limit {
					t.Errorf("got %v after %s, want a timeout after %s", err, info.Duration, tc.limit)
				}
				if info.RequestID != "job-1" || host.count(http.MethodPost) != 1 {
					t.Errorf("job %q was submitted %d times", info.RequestID, host.count(http.MethodPost))
				}
				header := host.requests[0].Header
				if header.Get("Prefer") != tc.prefer || header.Get("Cancel-After") != tc.cancelsAfter {
					t.Errorf("sent Prefer %q and Cancel-After %q", header.Get("Prefer"), header.Get("Cancel-After"))
				}
			})
		})
	}
}

func TestCanceledCall(t *testing.T) {
	host := &fakeReplicate{answers: []func() (int, string, error){says(201, processing)}}
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		time.AfterFunc(10*time.Second, cancel)
		_, info, err, _ := host.readText(t, ctx, "")
		if ErrorCode(err) != "canceled" || info.Duration != 10*time.Second {
			t.Errorf("got %v after %s", err, info.Duration)
		}
	})
}

func TestTimeLimitIsChecked(t *testing.T) {
	t.Setenv("REPLICATE_API_TOKEN", testToken)
	for config, valid := range map[string]bool{
		`"timeout_seconds":420`:  true,
		`"timeout_seconds":421`:  false,
		`"timeout_seconds":0`:    false,
		`"timeout_seconds":-1`:   false,
		`"timeout_seconds":"60"`: false,
	} {
		_, err := NewSegmenter(testModel("REPLICATE", "a/b", "segmentation", `{"segmentation_adapter":"replicate_segmentation",`+config+`}`))
		if (err == nil) != valid || err != nil && !strings.Contains(err.Error(), "REPLICATE/a/b") {
			t.Errorf("%s: got error %v", config, err)
		}
	}
}

func TestBillingAndQueue(t *testing.T) {
	host := &fakeReplicate{answers: []func() (int, string, error){says(201, succeeded)}}
	_, info, err, _ := host.readText(t, context.Background(), `,"price":{"usd":0.002,"per":"second"}`)
	if err != nil {
		t.Fatal(err)
	}
	if info.BilledUnit != "second" || info.BilledQuantity != 4 || info.CostUSD == nil || *info.CostUSD != 0.008 {
		t.Errorf("got %+v, want 4 seconds for $0.008", info)
	}
	if info.Queue == nil || *info.Queue != 3250*time.Millisecond || info.ColdStart != nil {
		t.Errorf("got queue %v and cold start %v", info.Queue, info.ColdStart)
	}

	for name, config := range map[string]string{"no price": "", "price of another unit": `,"price":{"usd":0.002,"per":"image"}`} {
		if _, info, err, _ := host.readText(t, context.Background(), config); err != nil || info.CostUSD != nil || info.BilledQuantity != 4 {
			t.Errorf("%s: got %+v, %v", name, info, err)
		}
	}

	// What an official model costs is not known, and a failed run is free.
	model, err := newReplicateModel(testModel("REPLICATE", "openai/clip", "embedding", "{}"), time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	model.billsSeconds = false
	prediction := map[string]any{"status": "succeeded", "metrics": map[string]any{"predict_time": 4.0}}
	var official, failed CallInfo
	model.note(&official, prediction)
	model.billsSeconds, prediction["status"] = true, "failed"
	model.note(&failed, prediction)
	if official.BilledUnit != "" || failed.BilledUnit != "" {
		t.Errorf("got units %q and %q", official.BilledUnit, failed.BilledUnit)
	}
}

func TestAskedWaitInTheText(t *testing.T) {
	var got []time.Duration
	for _, body := range []string{
		`{"detail":"Request was throttled. Your rate limit resets in ~30s."}`,
		`{"detail":"Request was throttled. Expected available in 1 second."}`,
		`{"detail":"fits in 24 seconds"}`,
		``,
	} {
		got = append(got, replicateAskedWait([]byte(body)))
	}
	if want := []time.Duration{30 * time.Second, time.Second, 0, 0}; !slices.Equal(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
}
