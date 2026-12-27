package retry

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/synctest"
	"time"
)

func TestWait(t *testing.T) {
	for name, tc := range map[string]struct {
		attempt  int
		asked    time.Duration
		timeLeft time.Duration
		repeats  bool
		// The wait is in [least, least+1s].
		least time.Duration
	}{
		"first":                         {attempt: 1, repeats: true, least: 2 * time.Second},
		"second is longer":              {attempt: 2, repeats: true, least: 8 * time.Second},
		"no attempt left":               {attempt: 3},
		"as long as asked":              {attempt: 1, asked: 40 * time.Second, repeats: true, least: 40 * time.Second},
		"never shorter than its own":    {attempt: 2, asked: time.Second, repeats: true, least: 8 * time.Second},
		"asked for too long":            {attempt: 1, asked: time.Hour},
		"time ends before the wait":     {attempt: 1, asked: 40 * time.Second, timeLeft: 30 * time.Second},
		"enough time for the wait":      {attempt: 1, asked: 40 * time.Second, timeLeft: time.Minute, repeats: true, least: 40 * time.Second},
		"the longest wait is permitted": {attempt: 1, asked: 2 * time.Minute, repeats: true, least: 2 * time.Minute},
	} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				ctx := context.Background()
				if tc.timeLeft > 0 {
					var cancel context.CancelFunc
					ctx, cancel = context.WithTimeout(ctx, tc.timeLeft)
					defer cancel()
				}
				start := time.Now()
				repeats := Default.Wait(ctx, tc.attempt, tc.asked)
				waited := time.Since(start)
				if repeats != tc.repeats || waited < tc.least || waited > tc.least+time.Second || (!repeats && waited != 0) {
					t.Errorf("got %t after %s", repeats, waited)
				}
			})
		})
	}
}

func TestWaitEndsWithItsContext(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		time.AfterFunc(time.Second, cancel)
		start := time.Now()
		if Default.Wait(ctx, 1, time.Minute) || time.Since(start) != time.Second {
			t.Errorf("a canceled wait took %s", time.Since(start))
		}
	})
}

func TestAfter(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		for _, tc := range []struct {
			name, value string
			want        time.Duration
		}{
			{"Retry-After", "", 0},
			{"Retry-After", "7", 7 * time.Second},
			{"Retry-After", "0.5", 500 * time.Millisecond},
			{"Retry-After", time.Now().Add(90 * time.Second).UTC().Format(http.TimeFormat), 90 * time.Second},
			{"Retry-After", time.Now().Add(-time.Minute).UTC().Format(http.TimeFormat), 0},
			{"Retry-After", "soon", 0},
			{"Retry-After", "-3", 0},
			{"Retry-After", "NaN", 0},
			{"Retry-After", "1e300", 24 * time.Hour},
			{"Retry-After-Ms", "1500", 1500 * time.Millisecond},
		} {
			if got := After(http.Header{tc.name: {tc.value}}); got != tc.want {
				t.Errorf("%s: %q = %s, want %s", tc.name, tc.value, got, tc.want)
			}
		}
	})
}

func TestTransportNotesTheAskedWait(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Retry-After", "7")
		w.WriteHeader(http.StatusTooManyRequests)
	}))
	url := server.URL
	client := &http.Client{Transport: Transport{}}
	send := func() (time.Duration, error) {
		ctx, asked := WithAskedWait(context.Background())
		request, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
		if err != nil {
			t.Fatal(err)
		}
		response, err := client.Do(request)
		if err == nil {
			response.Body.Close()
		}
		return asked(), err
	}
	if asked, err := send(); err != nil || asked != 7*time.Second {
		t.Errorf("got %s, %v", asked, err)
	}
	server.Close()
	if asked, err := send(); !ConnectionFailed(err) || asked != 0 {
		t.Errorf("a refused connection gives %s, %v", asked, err)
	}
	if ConnectionFailed(errors.New("other")) || ConnectionFailed(nil) {
		t.Error("another error is taken for a connection failure")
	}
}
