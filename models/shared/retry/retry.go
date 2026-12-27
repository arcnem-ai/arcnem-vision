// Package retry holds the one set of rules for repeating a call to another
// service: which failures can pass, how often to try and how long to wait. The
// callers keep what differs, such as what they log and which of their calls are
// safe to send twice.
package retry

import (
	"context"
	"errors"
	"io"
	"math/rand/v2"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// Policy is how often and how patiently a call is repeated.
type Policy struct {
	// Attempts counts the first call too.
	Attempts int
	// Delay is the wait after the first failure. Each later wait is four times
	// as long.
	Delay time.Duration
	// MaxWait is the longest wait that a service may ask for. One that asks for
	// more, such as a used-up daily quota, is not called again.
	MaxWait time.Duration
}

// Default waits about 2 and 8 seconds, or as long as the service asks for.
var Default = Policy{Attempts: 3, Delay: 2 * time.Second, MaxWait: 2 * time.Minute}

// Wait blocks until the call may be repeated after its failed attempt, counted
// from 1. asked is the wait that the service asked for, or 0. It returns false
// when the call must not be repeated: no attempt is left, the service asks for
// too long a wait, or ctx ends before the wait does. The last one returns at
// once, so the caller reports the failure and not a timeout.
func (p Policy) Wait(ctx context.Context, attempt int, asked time.Duration) bool {
	if attempt >= p.Attempts || asked > p.MaxWait {
		return false
	}
	wait := p.Delay << (2 * (attempt - 1))
	wait = max(wait, asked)
	// Only ever longer, so calls that failed together do not return together
	// and none returns before the service allows it.
	if p.Delay > 1 {
		wait += rand.N(p.Delay / 2)
	}
	if deadline, ok := ctx.Deadline(); ok && time.Until(deadline) <= wait {
		return false
	}
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

// TransientStatus says whether an HTTP status can pass on its own.
func TransientStatus(status int) bool {
	switch status {
	case http.StatusTooManyRequests,
		http.StatusInternalServerError, http.StatusBadGateway,
		http.StatusServiceUnavailable, http.StatusGatewayTimeout,
		// Anthropic's "overloaded", its equivalent of a 503.
		529:
		return true
	default:
		return false
	}
}

// ConnectionFailed says whether err means that a service was not reached or
// that the connection broke before its answer was complete. The service can
// still have received the request.
func ConnectionFailed(err error) bool {
	var opErr *net.OpError
	var netErr net.Error
	return errors.As(err, &opErr) ||
		(errors.As(err, &netErr) && netErr.Timeout()) ||
		errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF)
}

// After reads the wait that an answer asks for, or 0 when it names none.
// Retry-After holds seconds or a date; OpenAI also sends milliseconds.
func After(header http.Header) time.Duration {
	if wait, ok := parseWait(header.Get("Retry-After-Ms"), time.Millisecond); ok {
		return wait
	}
	value := header.Get("Retry-After")
	if wait, ok := parseWait(value, time.Second); ok {
		return wait
	}
	if date, err := http.ParseTime(value); err == nil {
		return max(0, time.Until(date))
	}
	return 0
}

func parseWait(value string, unit time.Duration) (time.Duration, bool) {
	number, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
	if err != nil || !(number >= 0) {
		return 0, false
	}
	// A day is over every MaxWait and cannot overflow.
	return time.Duration(min(number*float64(unit), float64(24*time.Hour))), true
}

type askedWaitKey struct{}

// WithAskedWait returns a context for one call. After the call, the function
// gives the wait that the last answer on it asked for. The call's HTTP client
// must use Transport. This reaches the header of clients whose errors drop it.
func WithAskedWait(ctx context.Context) (context.Context, func() time.Duration) {
	var asked time.Duration
	return context.WithValue(ctx, askedWaitKey{}, &asked), func() time.Duration { return asked }
}

// Transport notes the wait that an answer asks for, see WithAskedWait. A nil
// Base means http.DefaultTransport.
type Transport struct{ Base http.RoundTripper }

func (t Transport) RoundTrip(request *http.Request) (*http.Response, error) {
	base := t.Base
	if base == nil {
		base = http.DefaultTransport
	}
	response, err := base.RoundTrip(request)
	if asked, ok := request.Context().Value(askedWaitKey{}).(*time.Duration); ok {
		*asked = 0
		if err == nil {
			*asked = After(response.Header)
		}
	}
	return response, err
}
