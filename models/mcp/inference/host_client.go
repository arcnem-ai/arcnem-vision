package inference

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/arcnem-ai/arcnem-vision/models/shared/providers"
	"github.com/arcnem-ai/arcnem-vision/models/shared/retry"
	"github.com/arcnem-ai/arcnem-vision/models/shared/s3"
)

const (
	hostCleanupTimeout  = 10 * time.Second
	providerDetailLimit = 300
)

// hostRetry is how requests to a host are repeated.
var hostRetry = retry.Default

// hostClient is the one way to a host, so all requests have the same headers,
// repeats and errors.
type hostClient struct {
	// name is the host in errors and logs.
	name string
	// provider is the company in the model rows.
	provider string
	// header is sent with every request, repeats too.
	header map[string]string
	// status corrects the status of an error answer, for a host whose own is
	// misleading. It can be nil.
	status func(status int, body []byte) int
	// detail is what an error answer says. It must not quote an unknown body.
	detail func(status int, body []byte) string
	// askedWait reads the wait from the body of an error answer, for a host that
	// does not name it in a header. It can be nil.
	askedWait func(body []byte) time.Duration
	http      *http.Client
}

type hostRequest struct {
	method string
	url    string
	body   []byte
	// header wins over the header of the client. An empty value takes one off.
	header map[string]string
	// maxBytes limits the answer. 0 is no limit.
	maxBytes int64
}

type hostAnswer struct {
	body        []byte
	contentType string
}

// hostStatusError is an error answer of a host.
type hostStatusError struct {
	host string
	// provider is the company in the model rows.
	provider string
	status   int
	asked    time.Duration
	detail   string
}

func (e *hostStatusError) Error() string {
	return fmt.Sprintf("%s request failed status=%d: %s", e.host, e.status, e.detail)
}

// hostUnreachableError is a request that got no answer.
type hostUnreachableError struct {
	provider string
	error
}

func (e *hostUnreachableError) Unwrap() error { return e.error }

// ProviderFailure says why a provider did not do a job, or nil when that is not
// something a person can act on. A result that could not be downloaded is not the
// provider's refusal.
func ProviderFailure(err error) *providers.Failure {
	if ErrorCode(err) == codeResultUnavailable {
		return nil
	}
	var refused *hostStatusError
	if errors.As(err, &refused) {
		return providers.Explain(refused.provider, providers.Answer{Status: refused.status, Text: refused.detail})
	}
	var unreachable *hostUnreachableError
	if ErrorCode(err) == codeConnectionFailed && errors.As(err, &unreachable) {
		return providers.Explain(unreachable.provider, providers.Answer{})
	}
	return nil
}

// send makes a request that is answered with a JSON object, or with nothing: then
// the result is nil.
func (c *hostClient) send(ctx context.Context, info *CallInfo, request hostRequest) (map[string]any, error) {
	answer, err := c.fetch(ctx, info, request)
	if err != nil || len(bytes.TrimSpace(answer.body)) == 0 {
		return nil, err
	}
	var object map[string]any
	if err := json.Unmarshal(answer.body, &object); err != nil {
		// The error of encoding/json can quote the body, which can be a page.
		return nil, InvalidAnswer(fmt.Errorf("%s answered with something that is not a JSON object", c.name))
	}
	return object, nil
}

// fetch makes one request and repeats it while that is safe. info counts the
// repeats.
func (c *hostClient) fetch(ctx context.Context, info *CallInfo, request hostRequest) (hostAnswer, error) {
	for attempt := 1; ; attempt++ {
		answer, err := c.fetchOnce(ctx, request)
		if err == nil {
			return answer, nil
		}
		var failure *hostStatusError
		var asked time.Duration
		if errors.As(err, &failure) {
			asked = failure.asked
		}
		if !repeatable(request.method, err) || !hostRetry.Wait(ctx, attempt, asked) {
			return hostAnswer{}, err
		}
		info.Attempts++
		log.Printf("%s request repeated method=%s attempt=%d code=%s", c.name, request.method, attempt+1, ErrorCode(err))
	}
}

// repeatable says whether a failed request may be sent again. A POST starts a
// paid job or stores an image, so it is only repeated when the host surely did
// not take it. After a lost connection or an answer of a gateway (502 and 504)
// that is not known: the job can be running.
func repeatable(method string, err error) bool {
	var failure *hostStatusError
	answered := errors.As(err, &failure)
	if method != http.MethodPost {
		if answered {
			return retry.TransientStatus(failure.status)
		}
		return retry.ConnectionFailed(err)
	}
	if answered {
		switch failure.status {
		case http.StatusTooManyRequests, http.StatusInternalServerError, http.StatusServiceUnavailable:
			return true
		}
		return false
	}
	var connection *net.OpError
	return errors.As(err, &connection) && connection.Op == "dial"
}

func (c *hostClient) fetchOnce(ctx context.Context, request hostRequest) (hostAnswer, error) {
	httpRequest, err := http.NewRequestWithContext(ctx, request.method, request.url, bytes.NewReader(request.body))
	if err != nil {
		return hostAnswer{}, fmt.Errorf("failed to build %s request: %w", c.name, s3.DownloadError(request.url, err))
	}
	httpRequest.Header.Set("Content-Type", "application/json")
	for _, header := range []map[string]string{c.header, request.header} {
		for name, value := range header {
			if value == "" {
				httpRequest.Header.Del(name)
			} else {
				httpRequest.Header.Set(name, value)
			}
		}
	}

	response, err := c.http.Do(httpRequest)
	if err != nil {
		return hostAnswer{}, &callError{codeConnectionFailed, &hostUnreachableError{c.provider, fmt.Errorf("%s request failed %w", c.name, s3.DownloadError(request.url, err))}}
	}
	defer response.Body.Close()
	reader := io.Reader(response.Body)
	if request.maxBytes > 0 {
		reader = io.LimitReader(reader, request.maxBytes+1)
	}
	body, err := io.ReadAll(reader)

	if response.StatusCode < 200 || response.StatusCode >= 300 {
		status := response.StatusCode
		if c.status != nil {
			status = c.status(status, body)
		}
		failure := &hostStatusError{
			host:     c.name,
			provider: c.provider,
			status:   status,
			asked:    retry.After(response.Header),
			detail:   c.detail(status, body),
		}
		if c.askedWait != nil {
			failure.asked = max(failure.asked, c.askedWait(body))
		}
		return hostAnswer{}, &callError{strconv.Itoa(status), failure}
	}
	if err != nil {
		return hostAnswer{}, &callError{codeConnectionFailed, fmt.Errorf("failed to read %s's answer %w", c.name, s3.DownloadError(request.url, err))}
	}
	if request.maxBytes > 0 && int64(len(body)) > request.maxBytes {
		return hostAnswer{}, InvalidAnswer(fmt.Errorf("%s's answer is over %d bytes", c.name, request.maxBytes))
	}
	return hostAnswer{body: body, contentType: response.Header.Get("Content-Type")}, nil
}

var dataURIPattern = regexp.MustCompile(`(?i)data:[a-z0-9.+/-]*(;[a-z0-9=-]+)*,[^\s"'<>]*`)

// providerText is a host's own text for an error: one short line without links
// and image data.
func providerText(text string) string {
	text = dataURIPattern.ReplaceAllString(s3.RemoveAllLinks(text), "[data removed]")
	runes := []rune(strings.Join(strings.Fields(text), " "))
	if len(runes) > providerDetailLimit {
		return string(runes[:providerDetailLimit]) + "..."
	}
	return string(runes)
}

func asString(value any) string {
	text, _ := value.(string)
	return strings.TrimSpace(text)
}
