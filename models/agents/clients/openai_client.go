package clients

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"reflect"

	"github.com/arcnem-ai/arcnem-vision/models/agents/enums"
	"github.com/sashabaranov/go-openai"
	"github.com/tmc/langchaingo/llms"
)

// OpenAIClient bridges the graph's model interface to the SDK's Responses API.
type OpenAIClient struct {
	client *openai.Client
	model  string
}

func NewOpenAIClient(modelName string) (*OpenAIClient, error) {
	return newOpenAIClient(modelName, "")
}

func newOpenAIClient(modelName string, baseURL string) (*OpenAIClient, error) {
	key, err := requireAPIKey(enums.ModelProviderOpenAI)
	if err != nil {
		return nil, err
	}
	cfg := openai.DefaultConfig(key)
	if baseURL != "" {
		cfg.BaseURL = baseURL
	}
	cfg.HTTPClient = providerHTTPClient(providerCallTimeout)
	return &OpenAIClient{client: openai.NewClientWithConfig(cfg), model: modelName}, nil
}

func (m *OpenAIClient) Call(ctx context.Context, prompt string, options ...llms.CallOption) (string, error) {
	r, err := m.GenerateContent(ctx, []llms.MessageContent{llms.TextParts(llms.ChatMessageTypeHuman, prompt)}, options...)
	if err != nil {
		return "", err
	}
	return r.Choices[0].Content, nil
}

func (m *OpenAIClient) SupportsReasoning() bool { return true }

func (m *OpenAIClient) GenerateContent(ctx context.Context, messages []llms.MessageContent, options ...llms.CallOption) (*llms.ContentResponse, error) {
	s, ok := ctx.Value(generationContextKey{}).(*generationSession)
	if !ok {
		s = &generationSession{}
	}
	req, input, err := responsesRequest(s, m.model, messages, options)
	if err != nil {
		return nil, err
	}
	response, err := m.client.CreateResponse(ctx, req)
	if err != nil {
		return nil, err
	}
	if response.Error != nil || response.Status != openai.ResponseStatusCompleted {
		return nil, unusableResponse(response)
	}
	choice, err := responsesChoice(response.Output)
	if err != nil {
		return nil, err
	}
	choice.GenerationInfo = map[string]any{"response_id": response.ID, "usage": response.Usage}
	log.Printf("openai responses id=%s model=%s reasoning_effort=%s status=%s", response.ID, req.Model, s.config.ReasoningEffort, response.Status)
	s.rememberResponses(messages, append(input, response.Output...), choice)
	return &llms.ContentResponse{Choices: []*llms.ContentChoice{choice}}, nil
}

// unusableResponse says why OpenAI answered with a 200 but not with a completed
// response. It leaves out OpenAI's own text.
func unusableResponse(response openai.CreateResponseResponse) error {
	if response.Error != nil {
		switch code := sanitizeDecisionErrorCode(response.Error.Code); code {
		case "server_error":
			return &openai.APIError{Code: code, HTTPStatusCode: http.StatusInternalServerError}
		case "rate_limit_exceeded":
			return &openai.APIError{Code: code, HTTPStatusCode: http.StatusTooManyRequests}
		case "image_content_policy_violation":
			return &ModelResponseError{Status: modelResponseRefused, Message: "OpenAI refused the image"}
		case "invalid_image", "invalid_image_format", "invalid_base64_image", "invalid_image_url", "invalid_image_mode",
			"image_too_large", "image_too_small", "image_file_too_large", "image_parse_error",
			"unsupported_image_media_type", "empty_image_file", "failed_to_download_image", "image_file_not_found":
			return &ModelResponseError{Status: modelInputUnsupported, Message: "OpenAI cannot take the image (" + code + ")"}
		default:
			return &ModelResponseError{Status: modelResponseFailed, Message: "the OpenAI response failed (" + code + ")"}
		}
	}
	if response.Status == openai.ResponseStatusFailed {
		return &ModelResponseError{Status: modelResponseFailed, Message: "the OpenAI response failed"}
	}
	reason := ""
	if response.IncompleteDetails != nil {
		reason = response.IncompleteDetails.Reason
	}
	if reason == "content_filter" {
		return &ModelResponseError{Status: modelResponseRefused, Message: "a content filter stopped the answer"}
	}
	return &ModelResponseError{Status: modelResponseIncomplete, Message: fmt.Sprintf("the OpenAI response is incomplete (%s %s)", response.Status, reason)}
}

// responsesRequest maps one model call to the Responses API, for every provider
// that speaks it. It also returns the input items, to continue from.
func responsesRequest(s *generationSession, modelName string, messages []llms.MessageContent, options []llms.CallOption) (openai.CreateResponseRequest, []any, error) {
	none := openai.CreateResponseRequest{}
	if err := s.config.Validate(); err != nil {
		return none, nil, err
	}
	if len(messages) < len(s.messages) || (len(s.messages) > 0 && !reflect.DeepEqual(messages[:len(s.messages)], s.messages)) {
		return none, nil, fmt.Errorf("Responses conversation history changed during invocation")
	}
	input := append([]any{}, s.responsesInput...)
	for _, message := range messages[len(s.messages):] {
		items, err := responsesInput(message)
		if err != nil {
			return none, nil, err
		}
		input = append(input, items...)
	}
	var opts llms.CallOptions
	for _, option := range options {
		option(&opts)
	}
	if opts.StreamingFunc != nil || opts.StreamingReasoningFunc != nil || len(opts.Functions) != 0 || opts.N > 1 || opts.CandidateCount > 1 || len(opts.StopWords) > 0 {
		return none, nil, fmt.Errorf("unsupported Responses call options")
	}
	store := false
	req := openai.CreateResponseRequest{
		Model: modelName, Input: input, Store: &store,
		Include:         []openai.ResponseInclude{openai.ResponseIncludeReasoningEncryptedContent},
		MaxOutputTokens: s.config.MaxOutputTokens,
	}
	if opts.Model != "" {
		req.Model = opts.Model
	}
	if opts.MaxTokens != 0 {
		req.MaxOutputTokens = opts.MaxTokens
	}
	if s.config.ReasoningEffort != "" {
		req.Reasoning = &openai.ResponseReasoning{Effort: s.config.ReasoningEffort}
	}
	if opts.Temperature != 0 {
		v := float32(opts.Temperature)
		req.Temperature = &v
	}
	if opts.TopP != 0 {
		v := float32(opts.TopP)
		req.TopP = &v
	}
	if s.config.StructuredOutput != nil {
		req.Text = &openai.ResponseTextConfig{Format: &openai.ResponseTextFormat{
			Type:   "json_schema",
			Name:   s.config.StructuredOutput.Name,
			Schema: s.config.StructuredOutput.Schema,
			Strict: true,
		}}
	} else if opts.JSONMode {
		req.Text = &openai.ResponseTextConfig{Format: &openai.ResponseTextFormat{Type: "json_object"}}
	}
	for _, tool := range opts.Tools {
		if tool.Type != "function" || tool.Function == nil {
			return none, nil, fmt.Errorf("unsupported Responses tool type %q", tool.Type)
		}
		fn := tool.Function
		t := openai.NewResponseFunctionTool(openai.FunctionDefinition{Name: fn.Name, Description: fn.Description, Parameters: fn.Parameters, Strict: fn.Strict})
		// Responses defaults to strict schemas; preserve optional MCP arguments.
		t.Parameters["strict"] = fn.Strict
		req.Tools = append(req.Tools, t)
	}
	switch choice := opts.ToolChoice.(type) {
	case nil:
	case string:
		req.ToolChoice = choice
	case llms.ToolChoice:
		if choice.Type != "function" || choice.Function == nil {
			return none, nil, fmt.Errorf("invalid Responses tool choice")
		}
		req.ToolChoice = map[string]any{"type": "function", "name": choice.Function.Name}
	default:
		return none, nil, fmt.Errorf("unsupported Responses tool choice %T", choice)
	}
	return req, input, nil
}

// responsesChoice reads the output items of a completed response. Its errors are
// ModelResponseErrors.
func responsesChoice(output []any) (*llms.ContentChoice, error) {
	invalid := func(message string) error {
		return &ModelResponseError{Status: modelResponseInvalid, Message: message}
	}
	choice := &llms.ContentChoice{StopReason: "stop"}
	for _, raw := range output {
		data, err := json.Marshal(raw)
		if err != nil {
			return nil, invalid("Responses output item could not be read")
		}
		var item openai.ResponseOutputItem
		if err := json.Unmarshal(data, &item); err != nil {
			return nil, invalid("Responses output item could not be read")
		}
		switch item.Type {
		case "reasoning":
		case "message":
			for _, part := range item.Content {
				switch part.Type {
				case "output_text":
					choice.Content += part.Text
				case "refusal":
					return nil, &ModelResponseError{Status: modelResponseRefused, Message: "Responses refused the request"}
				default:
					return nil, invalid(fmt.Sprintf("unsupported Responses output content %q", part.Type))
				}
			}
		case "function_call":
			if item.CallID == "" || item.Name == "" || !json.Valid([]byte(item.Arguments)) {
				return nil, invalid("invalid Responses function call")
			}
			choice.ToolCalls = append(choice.ToolCalls, llms.ToolCall{ID: item.CallID, Type: "function", FunctionCall: &llms.FunctionCall{Name: item.Name, Arguments: item.Arguments}})
		default:
			return nil, invalid(fmt.Sprintf("unsupported Responses output item %q", item.Type))
		}
	}
	if choice.Content == "" && len(choice.ToolCalls) == 0 {
		return nil, invalid("Responses returned no text or tool calls")
	}
	if len(choice.ToolCalls) > 0 {
		choice.StopReason = "tool_calls"
	}
	return choice, nil
}

// rememberResponses keeps the raw output items, including opaque reasoning, next
// to the message langgraphgo builds from the same reply.
func (s *generationSession) rememberResponses(messages []llms.MessageContent, items []any, choice *llms.ContentChoice) {
	ai := llms.MessageContent{Role: llms.ChatMessageTypeAI}
	if choice.Content != "" {
		ai.Parts = append(ai.Parts, llms.TextPart(choice.Content))
	}
	for _, call := range choice.ToolCalls {
		ai.Parts = append(ai.Parts, call)
	}
	s.responsesInput = items
	s.messages = append(append([]llms.MessageContent{}, messages...), ai)
}

func responsesInput(message llms.MessageContent) ([]any, error) {
	role := ""
	switch message.Role {
	case llms.ChatMessageTypeHuman:
		role = "user"
	case llms.ChatMessageTypeAI:
		role = "assistant"
	case llms.ChatMessageTypeSystem:
		role = "system"
	case llms.ChatMessageTypeTool:
		role = "tool"
	default:
		return nil, fmt.Errorf("unsupported Responses message role %q", message.Role)
	}
	var items []any
	var content []any
	for _, part := range message.Parts {
		switch p := part.(type) {
		case llms.TextContent:
			if role == "tool" {
				return nil, fmt.Errorf("tool output requires a call ID")
			}
			contentType := "input_text"
			if role == "assistant" {
				contentType = "output_text"
			}
			content = append(content, openai.ResponseInputText{Type: contentType, Text: p.Text})
		case llms.ImageURLContent:
			if role != "user" || p.URL == "" {
				return nil, fmt.Errorf("invalid Responses image input")
			}
			content = append(content, openai.ResponseInputImage{Type: "input_image", ImageURL: p.URL, Detail: p.Detail})
		case llms.ToolCall:
			if role != "assistant" || p.ID == "" || p.FunctionCall == nil {
				return nil, fmt.Errorf("invalid Responses function history")
			}
			items = append(items, openai.ResponseOutputItem{Type: "function_call", CallID: p.ID, Name: p.FunctionCall.Name, Arguments: p.FunctionCall.Arguments})
		case llms.ToolCallResponse:
			if role != "tool" || p.ToolCallID == "" {
				return nil, fmt.Errorf("invalid Responses tool result")
			}
			items = append(items, openai.ResponseFunctionCallOutput{Type: "function_call_output", CallID: p.ToolCallID, Output: p.Content})
		default:
			return nil, fmt.Errorf("unsupported Responses input part %T", part)
		}
	}
	if len(content) > 0 {
		items = append([]any{openai.ResponseInputMessage{Role: role, Content: content}}, items...)
	}
	return items, nil
}
