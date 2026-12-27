package inference

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
)

// CallInfo says what one call of a model took. A failed call has one too, with
// what is known until then. It never holds the input or the result.
type CallInfo struct {
	// RequestID is the host's own name of the job. It is empty when the host
	// accepted none or names none.
	RequestID string
	// Attempts is 1 and one more for each request to the host that was repeated.
	Attempts int
	// ColdStart is nil when the host does not say.
	ColdStart *bool
	// Queue is how long the job waited at the host, or nil when it does not say.
	Queue *time.Duration
	// Duration is from the first request to the host's answer, with all waits.
	Duration time.Duration
	// BilledUnit is what the host bills, such as "second". It is empty when that
	// is not known, and then BilledQuantity and CostUSD say nothing.
	BilledUnit     string
	BilledQuantity float64
	// CostUSD is an estimate from the price in the model row, or nil without one.
	CostUSD *float64
}

// The error codes that are not an HTTP status.
const (
	codeTimeout           = "timeout"
	codeCanceled          = "canceled"
	codeConnectionFailed  = "connection_failed"
	codeModelFailed       = "model_failed"
	codeInvalidAnswer     = "invalid_answer"
	codeInvalidInput      = "invalid_input"
	codeResultUnavailable = "result_unavailable"
)

type callError struct {
	code string
	err  error
}

func (e *callError) Error() string { return e.err.Error() }
func (e *callError) Unwrap() error { return e.err }

// ErrorCode is the short form of a failed call: an HTTP status or a fixed word,
// never the host's own text.
func ErrorCode(err error) string {
	var failure *callError
	if errors.As(err, &failure) {
		return failure.code
	}
	return "error"
}

// InvalidAnswer marks an answer that does not have what the job needs.
func InvalidAnswer(err error) error { return &callError{codeInvalidAnswer, err} }

// maxCallTimeout keeps a whole tool call, with the download of the image and of
// the result, under mcpCallTimeLimit in models/agents/clients/mcp.go.
const maxCallTimeout = 7 * time.Minute

// callConfig is what every adapter reads from the model row.
type callConfig struct {
	timeout time.Duration
	prices  prices
}

// price is what a host asks for one unit. It only serves an estimate.
type price struct {
	USD float64 `json:"usd"`
	Per string  `json:"per"`
}

// prices is one price, or a list for a host that bills several units.
type prices []price

func (p *prices) UnmarshalJSON(data []byte) error {
	if bytes.HasPrefix(data, []byte("[")) {
		return json.Unmarshal(data, (*[]price)(p))
	}
	var single *price
	if err := json.Unmarshal(data, &single); err != nil {
		return err
	}
	if *p = nil; single != nil {
		*p = prices{*single}
	}
	return nil
}

// readCallConfig reads the time limit of a call, which covers everything at the
// host with its waits and repeats, and the price if there is one.
func readCallConfig(model *dbmodels.Model, defaultTimeout time.Duration) (callConfig, error) {
	var config struct {
		TimeoutSeconds *int   `json:"timeout_seconds"`
		Prices         prices `json:"price"`
	}
	if err := decodeConfig(model, &config); err != nil {
		return callConfig{}, err
	}
	call := callConfig{timeout: defaultTimeout, prices: config.Prices}
	if seconds := config.TimeoutSeconds; seconds != nil {
		longest := int(maxCallTimeout.Seconds())
		if *seconds < 1 || *seconds > longest {
			return callConfig{}, fmt.Errorf("the config of model %s must have a timeout_seconds from 1 to %d", modelLabel(model), longest)
		}
		call.timeout = time.Duration(*seconds) * time.Second
	}
	return call, nil
}

// bill notes what the host bills for a call.
func (c callConfig) bill(info *CallInfo, unit string, quantity float64) {
	info.BilledUnit, info.BilledQuantity = unit, quantity
	for _, price := range c.prices {
		if price.Per == unit {
			cost := price.USD * quantity
			info.CostUSD = &cost
		}
	}
}

// withinTimeout gives a call at a host its time limit and measures it.
func withinTimeout[T any](ctx context.Context, timeout time.Duration, host string, call func(context.Context, *CallInfo) (T, error)) (T, CallInfo, error) {
	info := CallInfo{Attempts: 1}
	callCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	startedAt := time.Now()
	output, err := call(callCtx, &info)
	info.Duration = time.Since(startedAt)
	switch {
	case err == nil:
	case errors.Is(ctx.Err(), context.Canceled):
		err = &callError{codeCanceled, fmt.Errorf("the call was canceled: %w", ctx.Err())}
	case callCtx.Err() != nil:
		err = &callError{codeTimeout, fmt.Errorf("%s did not finish within %s: %w", host, info.Duration.Round(time.Second), context.DeadlineExceeded)}
	}
	return output, info, err
}
