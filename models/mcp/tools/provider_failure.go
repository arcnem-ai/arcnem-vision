package tools

import (
	"context"
	"errors"

	"github.com/arcnem-ai/arcnem-vision/models/mcp/inference"
	"github.com/arcnem-ai/arcnem-vision/models/shared/providers"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// WithProviderFailure adds to the error of a tool why a provider did not do its
// work, so the agents need not read it from the text.
func WithProviderFailure(next mcp.MethodHandler) mcp.MethodHandler {
	return func(ctx context.Context, method string, req mcp.Request) (mcp.Result, error) {
		result, err := next(ctx, method, req)
		answer, ok := result.(*mcp.CallToolResult)
		if err != nil || !ok || answer == nil || answer.GetError() == nil {
			return result, err
		}
		if failure := providerFailure(answer.GetError()); failure != nil {
			if answer.Meta == nil {
				answer.Meta = mcp.Meta{}
			}
			answer.Meta[providers.FailureMeta] = failure
		}
		return answer, nil
	}
}

func providerFailure(err error) *providers.Failure {
	var openAI openAIStatusError
	if errors.As(err, &openAI) {
		return providers.Explain(providers.OpenAI, providers.Answer{Status: openAI.StatusCode, Text: openAI.Preview})
	}
	return inference.ProviderFailure(err)
}
