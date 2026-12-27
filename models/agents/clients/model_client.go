package clients

import (
	"fmt"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/arcnem-ai/arcnem-vision/models/agents/enums"
	"github.com/arcnem-ai/arcnem-vision/models/shared/retry"
)

const providerCallTimeout = 5 * time.Minute

// providerHTTPClient notes the wait that a provider asks for in a header, which
// the errors of the clients do not have.
func providerHTTPClient(timeout time.Duration) *http.Client {
	return &http.Client{Transport: retry.Transport{}, Timeout: timeout}
}

// apiKeySettings names the environment variable that holds each provider's key.
var apiKeySettings = map[string]string{
	enums.ModelProviderOpenAI:     "OPENAI_API_KEY",
	enums.ModelProviderAnthropic:  "ANTHROPIC_API_KEY",
	enums.ModelProviderGoogle:     "GEMINI_API_KEY",
	enums.ModelProviderTypeSafe:   "TYPESAFE_API_KEY",
	enums.ModelProviderOpenRouter: "OPENROUTER_API_KEY",
}

func requireAPIKey(provider string) (string, error) {
	setting := apiKeySettings[provider]
	// A pasted key can bring a line break. The API trims its keys too.
	key := strings.TrimSpace(os.Getenv(setting))
	if key == "" {
		return "", fmt.Errorf("%s not set", setting)
	}
	return key, nil
}

func NewModelClient(provider string, modelName string) (any, error) {
	return NewModelClientAt(provider, modelName, "")
}

// NewModelClientAt sends requests to baseURL instead of the provider's public
// API, so tests can use a fake server. An empty baseURL means the public API.
func NewModelClientAt(provider string, modelName string, baseURL string) (any, error) {
	switch provider {
	case enums.ModelProviderOpenAI:
		return newOpenAIClient(modelName, baseURL)
	case enums.ModelProviderAnthropic:
		return newAnthropicClient(modelName, baseURL)
	case enums.ModelProviderGoogle:
		return newGoogleClient(modelName, baseURL)
	case enums.ModelProviderOpenRouter:
		return newOpenRouterClient(modelName, baseURL)
	default:
		return nil, fmt.Errorf("Provider %s not yet implemented", provider)
	}
}
