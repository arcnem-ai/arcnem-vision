// Package providers knows the companies that run our models: the setting with the
// key of each, and what their error answers mean. The agents and the MCP service
// share it, so one answer has one reason wherever it comes from.
package providers

import (
	"net/http"
	"regexp"

	"github.com/arcnem-ai/arcnem-vision/models/shared/retry"
)

const (
	OpenAI     = "OPENAI"
	Anthropic  = "ANTHROPIC"
	Google     = "GOOGLE"
	TypeSafe   = "TYPESAFE"
	OpenRouter = "OPENROUTER"
	Replicate  = "REPLICATE"
)

// KeySettings names the environment variable that holds each provider's key.
var KeySettings = map[string]string{
	OpenAI:     "OPENAI_API_KEY",
	Anthropic:  "ANTHROPIC_API_KEY",
	Google:     "GEMINI_API_KEY",
	TypeSafe:   "TYPESAFE_API_KEY",
	OpenRouter: "OPENROUTER_API_KEY",
	Replicate:  "REPLICATE_API_TOKEN",
}

// The reasons that a person can do something about. The API puts them into words
// in server/packages/api/src/lib/run-results/failure.ts.
const (
	KeyRefused   = "key_refused"
	NoCredit     = "no_credit"
	ModelMissing = "model_missing"
	ProviderDown = "provider_down"
)

// FailureMeta is the _meta field in which the MCP service gives the agents the
// Failure of a tool call.
const FailureMeta = "arcnem-vision/provider-failure"

// Failure is why a provider did not do its work. It names the setting of the key
// and never holds a key or the provider's own text.
type Failure struct {
	Reason     string `json:"reason"`
	Provider   string `json:"provider"`
	KeySetting string `json:"key_setting"`
}

// Answer is an error answer of a provider, as much as the caller knows of it.
type Answer struct {
	// Status is the HTTP status, or 0 when the provider was not reached.
	Status int
	// Code is the provider's name of the error.
	Code string
	// Text is the provider's sentence. It is only read, never kept.
	Text string
}

var (
	// A rate limit is not in here, although it also speaks of credit and quota:
	// Replicate's names the credit that would lift it, and Google's says "current
	// quota" for a limit per minute. A Google quota is known by its code.
	creditCodes = regexp.MustCompile(`(?i)^(insufficient_quota|quota_exceeded|billing_hard_limit_reached|billing_not_active|billing_error|payment_required|linked_organization_billing_unavailable|\w+_spend_limit_reached)$`)
	creditText  = regexp.MustCompile(`(?i)insufficient[_ ](quota|credits?|balance|funds)|credit balance is too low|reached your specified (workspace )?API usage limits|billing hard limit|spend(ing)? limit (is |was |has been )?(reached|exceeded|used up)`)
	// OpenAI does not serve the country that the request comes from. No key helps.
	regionCode = regexp.MustCompile(`(?i)\bunsupported_country_region_territory\b`)
	modelCodes = regexp.MustCompile(`(?i)^model_not_found$`)
	modelText  = regexp.MustCompile(`(?i)\bis not a valid model\b|\bmodel_not_found\b`)
)

// Explain gives the reason behind an answer, or nil when it has none of ours,
// such as a rate limit that passes or a request that the model cannot take.
// What the provider says about the account or the model wins over the status:
// Anthropic answers an empty account with a 400.
func Explain(provider string, answer Answer) *Failure {
	reason := ""
	switch {
	case creditCodes.MatchString(answer.Code), creditText.MatchString(answer.Text),
		answer.Status == http.StatusPaymentRequired:
		reason = NoCredit
	case modelCodes.MatchString(answer.Code), modelText.MatchString(answer.Text),
		answer.Status == http.StatusNotFound:
		reason = ModelMissing
	case regionCode.MatchString(answer.Code), regionCode.MatchString(answer.Text),
		// OpenRouter's 403 is about a region, a host or the content. Its 401 is the key.
		provider == OpenRouter && answer.Status == http.StatusForbidden:
		return nil
	case answer.Status == http.StatusUnauthorized, answer.Status == http.StatusForbidden:
		reason = KeyRefused
	case answer.Status == 0, answer.Status == http.StatusRequestTimeout,
		answer.Status != http.StatusTooManyRequests && retry.TransientStatus(answer.Status):
		reason = ProviderDown
	default:
		return nil
	}
	return &Failure{Reason: reason, Provider: provider, KeySetting: KeySettings[provider]}
}
