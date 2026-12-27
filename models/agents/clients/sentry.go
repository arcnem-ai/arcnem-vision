package clients

import (
	"errors"
	"fmt"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/getsentry/sentry-go"
)

const sentryTimeout = 10 * time.Second

// SentryMessage is what leaves the installation: a fixed text and tags. Messages
// with the same Fingerprint are one issue in Sentry.
type SentryMessage struct {
	Text        string
	Fingerprint []string
	Tags        map[string]string
}

// SentryClient sends messages to the project in SENTRY_DSN.
type SentryClient struct {
	client *sentry.Client
	answer *sentryAnswer
}

// sentryAnswer keeps whether Sentry took the message: the SDK does not say.
type sentryAnswer struct{ err error }

func (a *sentryAnswer) RoundTrip(request *http.Request) (*http.Response, error) {
	response, err := http.DefaultTransport.RoundTrip(request)
	switch {
	case err != nil:
		// The error can hold the address, which has the key of the project.
		a.err = errors.New("Sentry was not reached")
	case response.StatusCode < 200 || response.StatusCode > 299:
		a.err = fmt.Errorf("Sentry answered %d", response.StatusCode)
	default:
		a.err = nil
	}
	return response, err
}

// NewSentryClient returns nil without SENTRY_DSN: then nothing is sent.
func NewSentryClient() (*SentryClient, error) {
	dsn := strings.TrimSpace(os.Getenv("SENTRY_DSN"))
	if dsn == "" {
		return nil, nil
	}
	answer := &sentryAnswer{err: errors.New("the message was not sent")}
	transport := sentry.NewHTTPSyncTransport()
	transport.Timeout = sentryTimeout
	client, err := sentry.NewClient(sentry.ClientOptions{
		Dsn:           dsn,
		Transport:     transport,
		HTTPTransport: answer,
		// The defaults add facts about the machine and its modules.
		Integrations: func([]sentry.Integration) []sentry.Integration { return nil },
		BeforeSend: func(event *sentry.Event, _ *sentry.EventHint) *sentry.Event {
			event.ServerName = ""
			return event
		},
	})
	if err != nil {
		return nil, errors.New("SENTRY_DSN is not a valid Sentry DSN")
	}
	return &SentryClient{client: client, answer: answer}, nil
}

// Close ends the goroutines of the client. A nil client has none.
func (c *SentryClient) Close() {
	if c != nil {
		c.client.Close()
	}
}

// Send returns an error when Sentry did not take the message.
func (c *SentryClient) Send(message SentryMessage) error {
	event := sentry.NewEvent()
	event.Level = sentry.LevelError
	event.Message = message.Text
	event.Fingerprint = message.Fingerprint
	event.Tags = message.Tags
	c.client.CaptureEvent(event, nil, nil)
	return c.answer.err
}
