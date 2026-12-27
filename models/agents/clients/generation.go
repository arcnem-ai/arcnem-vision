package clients

import (
	"context"
	"fmt"

	"github.com/anthropics/anthropic-sdk-go/v2"
	"github.com/tmc/langchaingo/llms"
)

// GenerationConfig lives in worker/supervisor node config, not shared clients.
type GenerationConfig struct {
	ReasoningEffort  string                  `json:"reasoning_effort"`
	MaxOutputTokens  int                     `json:"max_output_tokens"`
	StructuredOutput *StructuredOutputConfig `json:"-"`
}

type StructuredOutputConfig struct {
	Name   string
	Schema any
}

func (c GenerationConfig) Validate() error {
	switch c.ReasoningEffort {
	case "", "none", "minimal", "low", "medium", "high", "xhigh", "max":
	default:
		return fmt.Errorf("invalid reasoning_effort %q", c.ReasoningEffort)
	}
	if c.MaxOutputTokens < 0 {
		return fmt.Errorf("max_output_tokens must be positive when set")
	}
	if c.StructuredOutput != nil && (c.StructuredOutput.Name == "" || c.StructuredOutput.Schema == nil) {
		return fmt.Errorf("structured output requires a name and schema")
	}
	return nil
}

// generationValidator is implemented by clients whose provider accepts only
// some of the values GenerationConfig allows.
type generationValidator interface {
	ValidateGeneration(config GenerationConfig) error
}

// ValidateGeneration reports settings the node's model cannot honor, so a graph
// fails when it is built and not in the middle of a run.
func ValidateGeneration(model llms.Model, config GenerationConfig) error {
	if retrying, ok := model.(*retryingModel); ok {
		model = retrying.model
	}
	if validator, ok := model.(generationValidator); ok {
		return validator.ValidateGeneration(config)
	}
	return nil
}

type generationContextKey struct{}

// generationSession is one sequential model/tool conversation. messages is the
// graph's view of what was already sent; the provider fields hold the same
// turns as the provider returned them, including opaque reasoning.
type generationSession struct {
	config   GenerationConfig
	messages []llms.MessageContent

	responsesInput  []any
	anthropicSystem []anthropic.TextBlockParam
	anthropicTurns  []anthropic.MessageParam

	answers []ModelAnswer
}

// ModelAnswer says who answered one model call, for a provider that passes
// requests on to other hosts.
type ModelAnswer struct {
	Model        string `json:"model"`
	Host         string `json:"host,omitempty"`
	InputTokens  int    `json:"input_tokens"`
	OutputTokens int    `json:"output_tokens"`
	// CostUSD is nil when the provider did not give a cost.
	CostUSD *float64 `json:"cost_usd,omitempty"`
}

// ModelAnswers returns what WithGeneration's conversation recorded so far. It is
// empty for a provider that answers itself.
func ModelAnswers(ctx context.Context) []ModelAnswer {
	if s, ok := ctx.Value(generationContextKey{}).(*generationSession); ok {
		return s.answers
	}
	return nil
}

// WithGeneration starts one sequential model/tool conversation. Each invocation
// owns its encrypted reasoning; shared model clients never retain user content.
func WithGeneration(ctx context.Context, config GenerationConfig) context.Context {
	return context.WithValue(ctx, generationContextKey{}, &generationSession{config: config})
}

// ModelResponseError is a model reply the graph cannot use. Status is a fixed
// word that is safe to show; it never includes text from the request or reply.
type ModelResponseError struct {
	Status  string
	Message string
}

func (e *ModelResponseError) Error() string { return e.Message }

const (
	modelResponseRefused    = "refused"
	modelResponseIncomplete = "incomplete"
	modelResponseInvalid    = "invalid_response"
	modelInputUnsupported   = "unsupported_input"
)
