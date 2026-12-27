// Anthropic Messages API client.
//
// Confirmed on 2026-12-24 from https://platform.claude.com/docs (models
// overview, Messages API, structured outputs, vision, errors, preserved
// thinking) and anthropic-sdk-go v2.27.0:
//
//   - max_tokens is required, and thinking counts toward it.
//   - The current models reject temperature and top_p, and most of them reject a
//     forced tool_choice.
//   - A request cannot end with an assistant turn.
//   - Thinking blocks must be sent back unchanged, after an unchanged prefix.
//   - Structured output schemas reject numeric limits and array limits.
package clients

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"reflect"
	"strings"

	"github.com/anthropics/anthropic-sdk-go/v2"
	"github.com/anthropics/anthropic-sdk-go/v2/option"
	"github.com/arcnem-ai/arcnem-vision/models/agents/enums"
	"github.com/arcnem-ai/arcnem-vision/models/shared/imageutil"
	"github.com/tmc/langchaingo/llms"
)

const (
	anthropicDefaultMaxTokens = 16000
	// The API allows 10 MB of base64 text per image, which is 7.5 MB of data.
	anthropicImageMaxBytes     = 7_500_000
	anthropicImageMaxDimension = 8000
)

// AnthropicClient bridges the graph's model interface to the Messages API.
type AnthropicClient struct {
	client anthropic.Client
	model  string
}

func NewAnthropicClient(modelName string) (*AnthropicClient, error) {
	return newAnthropicClient(modelName, "")
}

func newAnthropicClient(modelName string, baseURL string) (*AnthropicClient, error) {
	key, err := requireAPIKey(enums.ModelProviderAnthropic)
	if err != nil {
		return nil, err
	}
	opts := []option.RequestOption{
		// Only ANTHROPIC_API_KEY selects the account; the SDK would otherwise
		// also read other variables and a developer's sign-in profile.
		option.WithoutEnvironmentDefaults(),
		option.WithAPIKey(key),
		option.WithHTTPClient(providerHTTPClient(providerCallTimeout)),
		option.WithRequestTimeout(providerCallTimeout),
		// WithProviderRetry is the one retry policy for every provider.
		option.WithMaxRetries(0),
	}
	if baseURL != "" {
		opts = append(opts, option.WithBaseURL(baseURL))
	}
	return &AnthropicClient{client: anthropic.NewClient(opts...), model: modelName}, nil
}

func (m *AnthropicClient) Call(ctx context.Context, prompt string, options ...llms.CallOption) (string, error) {
	r, err := m.GenerateContent(ctx, []llms.MessageContent{llms.TextParts(llms.ChatMessageTypeHuman, prompt)}, options...)
	if err != nil {
		return "", err
	}
	return r.Choices[0].Content, nil
}

func (m *AnthropicClient) SupportsReasoning() bool { return true }

func (m *AnthropicClient) ValidateGeneration(config GenerationConfig) error {
	switch config.ReasoningEffort {
	case "none", "minimal":
		return fmt.Errorf("reasoning_effort %q is not available for Claude models; use low, medium, high, xhigh or max", config.ReasoningEffort)
	}
	return nil
}

func (m *AnthropicClient) GenerateContent(ctx context.Context, messages []llms.MessageContent, options ...llms.CallOption) (*llms.ContentResponse, error) {
	s, ok := ctx.Value(generationContextKey{}).(*generationSession)
	if !ok {
		s = &generationSession{}
	}
	if err := s.config.Validate(); err != nil {
		return nil, err
	}
	if err := m.ValidateGeneration(s.config); err != nil {
		return nil, err
	}
	if len(messages) < len(s.messages) || (len(s.messages) > 0 && !reflect.DeepEqual(messages[:len(s.messages)], s.messages)) {
		return nil, errors.New("Claude conversation history changed during invocation")
	}
	system, turns, err := anthropicInput(s.anthropicSystem, s.anthropicTurns, messages[len(s.messages):])
	if err != nil {
		return nil, err
	}

	var opts llms.CallOptions
	for _, opt := range options {
		opt(&opts)
	}
	params, forcedTool, err := m.anthropicParams(s.config, opts)
	if err != nil {
		return nil, err
	}
	params.System = system
	params.Messages = turns

	response, err := m.client.Messages.New(ctx, params)
	if err != nil {
		return nil, err
	}
	usage := response.Usage
	log.Printf(
		"anthropic messages id=%s model=%s reasoning_effort=%s stop_reason=%s input_tokens=%d cache_read_input_tokens=%d cache_creation_input_tokens=%d output_tokens=%d",
		response.ID, params.Model, s.config.ReasoningEffort, response.StopReason,
		usage.InputTokens, usage.CacheReadInputTokens, usage.CacheCreationInputTokens, usage.OutputTokens,
	)

	choice, err := anthropicChoice(response, params.OutputConfig.Format.Schema != nil)
	if err != nil {
		return nil, err
	}
	if forcedTool != "" {
		if !json.Valid([]byte(choice.Content)) {
			return nil, &ModelResponseError{Status: modelResponseInvalid, Message: "Claude returned invalid tool arguments"}
		}
		choice.ToolCalls = []llms.ToolCall{{
			ID:           "call_" + response.ID,
			Type:         "function",
			FunctionCall: &llms.FunctionCall{Name: forcedTool, Arguments: choice.Content},
		}}
		choice.Content = ""
		choice.StopReason = "tool_calls"
		// The reply was text, not a tool call, so it cannot be continued as one.
		return &llms.ContentResponse{Choices: []*llms.ContentChoice{choice}}, nil
	}

	// Match langgraphgo's message while retaining the reply as it was returned.
	ai := llms.MessageContent{Role: llms.ChatMessageTypeAI}
	if choice.Content != "" {
		ai.Parts = append(ai.Parts, llms.TextPart(choice.Content))
	}
	for _, call := range choice.ToolCalls {
		ai.Parts = append(ai.Parts, call)
	}
	s.anthropicSystem = system
	s.anthropicTurns = append(turns, response.ToParam())
	s.messages = append(append([]llms.MessageContent{}, messages...), ai)
	return &llms.ContentResponse{Choices: []*llms.ContentChoice{choice}}, nil
}

// anthropicParams maps settings and tools. It also returns the name of a tool
// the caller forces: the current models reject a forced tool_choice, so the
// tool's schema constrains the reply and the caller turns it into the call.
func (m *AnthropicClient) anthropicParams(config GenerationConfig, opts llms.CallOptions) (anthropic.MessageNewParams, string, error) {
	none := anthropic.MessageNewParams{}
	if opts.StreamingFunc != nil || opts.StreamingReasoningFunc != nil || len(opts.Functions) != 0 || opts.N > 1 || opts.CandidateCount > 1 || len(opts.StopWords) > 0 ||
		opts.Temperature != 0 || opts.TopP != 0 || opts.TopK != 0 || opts.JSONMode {
		return none, "", errors.New("unsupported Claude call options")
	}
	params := anthropic.MessageNewParams{Model: m.model, MaxTokens: anthropicDefaultMaxTokens}
	if opts.Model != "" {
		params.Model = opts.Model
	}
	if config.MaxOutputTokens != 0 {
		params.MaxTokens = int64(config.MaxOutputTokens)
	}
	if opts.MaxTokens != 0 {
		params.MaxTokens = int64(opts.MaxTokens)
	}
	params.OutputConfig.Effort = anthropic.OutputConfigEffort(config.ReasoningEffort)
	if config.StructuredOutput != nil {
		schema, err := anthropicSchema(config.StructuredOutput.Schema)
		if err != nil {
			return none, "", err
		}
		params.OutputConfig.Format.Schema = schema
	}

	parameters := make(map[string]any, len(opts.Tools))
	for _, tool := range opts.Tools {
		if tool.Type != "function" || tool.Function == nil {
			return none, "", fmt.Errorf("unsupported Claude tool type %q", tool.Type)
		}
		converted, err := anthropicTool(tool.Function)
		if err != nil {
			return none, "", err
		}
		parameters[tool.Function.Name] = tool.Function.Parameters
		params.Tools = append(params.Tools, anthropic.ToolUnionParam{OfTool: converted})
	}

	switch choice := opts.ToolChoice.(type) {
	case nil:
	case string:
		switch choice {
		case "", "auto":
		case "none":
			params.ToolChoice.OfNone = &anthropic.ToolChoiceNoneParam{}
		default:
			return none, "", fmt.Errorf("unsupported Claude tool choice %q", choice)
		}
	case llms.ToolChoice:
		if choice.Type != "function" || choice.Function == nil {
			return none, "", errors.New("invalid Claude tool choice")
		}
		forced, ok := parameters[choice.Function.Name]
		if !ok {
			return none, "", fmt.Errorf("Claude tool choice names unknown tool %q", choice.Function.Name)
		}
		if config.StructuredOutput != nil {
			return none, "", errors.New("Claude cannot combine a forced tool with structured output")
		}
		schema, err := anthropicSchema(forced)
		if err != nil {
			return none, "", err
		}
		params.OutputConfig.Format.Schema = schema
		// The tools stay declared because the history may contain their calls.
		params.ToolChoice.OfNone = &anthropic.ToolChoiceNoneParam{}
		return params, choice.Function.Name, nil
	default:
		return none, "", fmt.Errorf("unsupported Claude tool choice %T", choice)
	}
	return params, "", nil
}

func anthropicTool(fn *llms.FunctionDefinition) (*anthropic.ToolParam, error) {
	schema, err := jsonObject(fn.Parameters)
	if err != nil {
		return nil, fmt.Errorf("tool %q: %w", fn.Name, err)
	}
	if fn.Strict {
		prepareAnthropicSchema(schema)
	}
	tool := &anthropic.ToolParam{Name: fn.Name}
	if fn.Description != "" {
		tool.Description = anthropic.String(fn.Description)
	}
	if fn.Strict {
		tool.Strict = anthropic.Bool(true)
	}
	extra := map[string]any{}
	for key, value := range schema {
		switch key {
		case "type":
		case "properties":
			tool.InputSchema.Properties = value
		case "required":
			names, _ := value.([]any)
			for _, name := range names {
				if text, ok := name.(string); ok {
					tool.InputSchema.Required = append(tool.InputSchema.Required, text)
				}
			}
		default:
			extra[key] = value
		}
	}
	tool.InputSchema.ExtraFields = extra
	return tool, nil
}

func jsonObject(value any) (map[string]any, error) {
	if value == nil {
		return map[string]any{}, nil
	}
	encoded, err := json.Marshal(value)
	if err != nil {
		return nil, fmt.Errorf("encode schema: %w", err)
	}
	var object map[string]any
	if err := json.Unmarshal(encoded, &object); err != nil || object == nil {
		return nil, errors.New("schema must be a JSON object")
	}
	return object, nil
}

func anthropicSchema(value any) (map[string]any, error) {
	schema, err := jsonObject(value)
	if err != nil {
		return nil, err
	}
	prepareAnthropicSchema(schema)
	return schema, nil
}

// The API answers 400 to these keywords. The graph validates the reply against
// the full schema, so here they only move into the description.
var anthropicUnsupportedKeywords = []string{
	"minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf",
	"minItems", "maxItems", "uniqueItems",
}

func prepareAnthropicSchema(schema map[string]any) {
	var limits []string
	for _, keyword := range anthropicUnsupportedKeywords {
		if value, ok := schema[keyword]; ok {
			limits = append(limits, fmt.Sprintf("%s: %v", keyword, value))
			delete(schema, keyword)
		}
	}
	if len(limits) > 0 {
		description, _ := schema["description"].(string)
		schema["description"] = strings.TrimSpace(description + " (" + strings.Join(limits, ", ") + ")")
	}

	if properties, ok := schema["properties"].(map[string]any); ok {
		for _, property := range properties {
			if child, ok := property.(map[string]any); ok {
				prepareAnthropicSchema(child)
			}
		}
	}
	if items, ok := schema["items"].(map[string]any); ok {
		prepareAnthropicSchema(items)
	}
	if schemaHasType(schema, "object") {
		schema["additionalProperties"] = false
	}

	splitNullableEnum(schema)
}

// splitNullableEnum makes a nullable enum one branch of anyOf, with null as the
// other. It returns the branch that holds the values, or nil for other schemas.
func splitNullableEnum(schema map[string]any) map[string]any {
	values, isEnum := schema["enum"].([]any)
	if _, isUnion := schema["type"].([]any); !isEnum || !isUnion || !schemaHasType(schema, "null") {
		return nil
	}
	var allowed []any
	for _, value := range values {
		if value != nil {
			allowed = append(allowed, value)
		}
	}
	delete(schema, "type")
	delete(schema, "enum")
	branch := map[string]any{"enum": allowed}
	schema["anyOf"] = []any{branch, map[string]any{"type": "null"}}
	return branch
}

func schemaHasType(schema map[string]any, name string) bool {
	if schema["type"] == name {
		return true
	}
	types, _ := schema["type"].([]any)
	for _, value := range types {
		if value == name {
			return true
		}
	}
	return false
}

func anthropicChoice(response *anthropic.Message, structured bool) (*llms.ContentChoice, error) {
	switch response.StopReason {
	case anthropic.StopReasonEndTurn, anthropic.StopReasonToolUse:
	case anthropic.StopReasonRefusal:
		return nil, &ModelResponseError{Status: modelResponseRefused, Message: "Claude refused the request"}
	default:
		return nil, &ModelResponseError{Status: modelResponseIncomplete, Message: fmt.Sprintf("Claude response is incomplete (%s)", response.StopReason)}
	}

	invalid := func(message string) error {
		return &ModelResponseError{Status: modelResponseInvalid, Message: message}
	}
	choice := &llms.ContentChoice{StopReason: "stop", GenerationInfo: map[string]any{"response_id": response.ID, "usage": response.Usage}}
	for _, block := range response.Content {
		switch block.Type {
		case "thinking", "redacted_thinking":
		case "text":
			if structured {
				// The last text block holds the JSON.
				choice.Content = block.Text
			} else {
				choice.Content += block.Text
			}
		case "tool_use":
			if block.ID == "" || block.Name == "" || !json.Valid(block.Input) {
				return nil, invalid("invalid Claude tool call")
			}
			choice.ToolCalls = append(choice.ToolCalls, llms.ToolCall{ID: block.ID, Type: "function", FunctionCall: &llms.FunctionCall{Name: block.Name, Arguments: string(block.Input)}})
		default:
			return nil, invalid(fmt.Sprintf("unsupported Claude output block %q", block.Type))
		}
	}
	if (len(choice.ToolCalls) > 0) != (response.StopReason == anthropic.StopReasonToolUse) {
		return nil, invalid("Claude tool calls do not match the stop reason")
	}
	if choice.Content == "" && len(choice.ToolCalls) == 0 {
		return nil, invalid("Claude returned no text or tool calls")
	}
	if len(choice.ToolCalls) > 0 {
		choice.StopReason = "tool_calls"
	}
	return choice, nil
}

// anthropicInput appends messages to the turns already sent. Earlier turns are
// never edited, because thinking blocks are only valid after the same prefix.
func anthropicInput(system []anthropic.TextBlockParam, sent []anthropic.MessageParam, messages []llms.MessageContent) ([]anthropic.TextBlockParam, []anthropic.MessageParam, error) {
	turns := append([]anthropic.MessageParam{}, sent...)
	for _, message := range messages {
		if message.Role == llms.ChatMessageTypeSystem {
			if len(turns) > 0 {
				return nil, nil, errors.New("Claude system messages must come first")
			}
			for _, part := range message.Parts {
				text, ok := part.(llms.TextContent)
				if !ok {
					return nil, nil, fmt.Errorf("unsupported Claude system part %T", part)
				}
				if strings.TrimSpace(text.Text) != "" {
					system = append(system, anthropic.TextBlockParam{Text: text.Text})
				}
			}
			continue
		}
		blocks, err := anthropicBlocks(message)
		if err != nil {
			return nil, nil, err
		}
		if len(blocks) == 0 {
			continue
		}
		var last anthropic.MessageParam
		if len(turns) > len(sent) {
			last = turns[len(turns)-1]
		}
		assistant := message.Role == llms.ChatMessageTypeAI
		switch {
		case assistant && last.OfAssistant != nil:
			last.OfAssistant.Content = append(last.OfAssistant.Content, blocks...)
		case !assistant && last.OfUser != nil:
			// Parallel tool results must share one user turn.
			last.OfUser.Content = append(last.OfUser.Content, blocks...)
		case assistant:
			turns = append(turns, anthropic.NewAssistantMessage(blocks...))
		default:
			turns = append(turns, anthropic.NewUserMessage(blocks...))
		}
	}
	if len(turns) == 0 {
		return nil, nil, errors.New("Claude request has no messages")
	}
	if turns[len(turns)-1].OfAssistant != nil {
		turns = append(turns, anthropic.NewUserMessage(anthropic.NewTextBlock(continuePrompt)))
	}
	return system, turns, nil
}

func anthropicBlocks(message llms.MessageContent) ([]anthropic.ContentBlockParamUnion, error) {
	switch message.Role {
	case llms.ChatMessageTypeHuman, llms.ChatMessageTypeTool, llms.ChatMessageTypeAI:
	default:
		return nil, fmt.Errorf("unsupported Claude message role %q", message.Role)
	}
	var blocks []anthropic.ContentBlockParamUnion
	for _, part := range message.Parts {
		switch p := part.(type) {
		case llms.TextContent:
			if message.Role == llms.ChatMessageTypeTool {
				return nil, errors.New("tool output requires a call ID")
			}
			// The API rejects blank text blocks.
			if strings.TrimSpace(p.Text) != "" {
				blocks = append(blocks, anthropic.NewTextBlock(p.Text))
			}
		case llms.ImageURLContent:
			if message.Role != llms.ChatMessageTypeHuman {
				return nil, errors.New("invalid Claude image input")
			}
			block, err := anthropicImage(p.URL)
			if err != nil {
				return nil, err
			}
			blocks = append(blocks, block)
		case llms.ToolCall:
			if message.Role != llms.ChatMessageTypeAI || p.ID == "" || p.FunctionCall == nil || !json.Valid([]byte(p.FunctionCall.Arguments)) {
				return nil, errors.New("invalid Claude tool call history")
			}
			blocks = append(blocks, anthropic.NewToolUseBlock(p.ID, json.RawMessage(p.FunctionCall.Arguments), p.FunctionCall.Name))
		case llms.ToolCallResponse:
			if message.Role != llms.ChatMessageTypeTool || p.ToolCallID == "" {
				return nil, errors.New("invalid Claude tool result")
			}
			blocks = append(blocks, anthropic.NewToolResultBlock(p.ToolCallID, p.Content, false))
		default:
			return nil, fmt.Errorf("unsupported Claude input part %T", part)
		}
	}
	return blocks, nil
}

// anthropicImage has no counterpart for OpenAI's image detail setting.
func anthropicImage(imageURL string) (anthropic.ContentBlockParamUnion, error) {
	none := anthropic.ContentBlockParamUnion{}
	if strings.HasPrefix(imageURL, "https://") {
		return anthropic.NewImageBlock(anthropic.URLImageSourceParam{URL: imageURL}), nil
	}
	header, encoded, found := strings.Cut(strings.TrimPrefix(imageURL, "data:"), ",")
	mediaType, isBase64 := strings.CutSuffix(header, ";base64")
	if !strings.HasPrefix(imageURL, "data:") || !found || !isBase64 {
		return none, &ModelResponseError{Status: modelInputUnsupported, Message: "Claude images must be https or base64 data URLs"}
	}
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return none, &ModelResponseError{Status: modelInputUnsupported, Message: "Claude image is not valid base64"}
	}
	prepared, err := imageutil.PrepareImageBytes(data, mediaType, imageutil.PrepareOptions{
		MaxBytes:                anthropicImageMaxBytes,
		PassthroughMaxDimension: anthropicImageMaxDimension,
	})
	if err != nil {
		return none, &ModelResponseError{Status: modelInputUnsupported, Message: "image could not be resized to Claude's limits"}
	}
	mediaType = prepared.MIMEType
	if mediaType == "image/jpg" {
		mediaType = "image/jpeg"
	}
	switch mediaType {
	case "image/jpeg", "image/png", "image/gif", "image/webp":
	default:
		return none, &ModelResponseError{Status: modelInputUnsupported, Message: "Claude accepts JPEG, PNG, GIF and WebP images only"}
	}
	return anthropic.NewImageBlockBase64(mediaType, base64.StdEncoding.EncodeToString(prepared.Data)), nil
}
