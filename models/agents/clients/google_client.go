// Gemini client, on Google's Interactions API.
//
// Confirmed on 2026-12-23 from https://ai.google.dev/gemini-api/docs
// (Interactions API reference, function calling, structured output, thinking,
// image understanding, API errors, zero data retention) and, for a wrong key,
// from the API itself:
//
//   - The Interactions API is the recommended one, and its stable version is v1.
//     generateContent is the legacy API.
//   - Google stores interactions unless store is false. The whole history then
//     goes with every request, and the model's own steps, which hold its
//     encrypted thoughts, must go back unchanged.
//   - max_output_tokens includes thinking. total_output_tokens does not.
//   - temperature and top_p are ignored, and top_k is refused.
//   - Limits that a schema's decoder cannot enforce are ignored, not refused.
//   - A wrong key is a 400 with the reason API_KEY_INVALID, in a JSON list.
//
// This is a plain HTTP client because Google's Go SDK also brings gRPC and
// Google Cloud's sign-in, which a plain key does not need.
package clients

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"reflect"
	"strings"

	"github.com/arcnem-ai/arcnem-vision/models/agents/enums"
	"github.com/tmc/langchaingo/llms"
)

const googleMaxResponseBytes = 64 * 1024 * 1024

// GoogleClient bridges the graph's model interface to the Interactions API.
type GoogleClient struct {
	http    *http.Client
	baseURL string
	key     string
	model   string
}

func NewGoogleClient(modelName string) (*GoogleClient, error) {
	return newGoogleClient(modelName, "")
}

func newGoogleClient(modelName string, baseURL string) (*GoogleClient, error) {
	key, err := requireAPIKey(enums.ModelProviderGoogle)
	if err != nil {
		return nil, err
	}
	if baseURL == "" {
		baseURL = googleBaseURL
	}
	return &GoogleClient{
		http:    googleHTTPClient(providerCallTimeout),
		baseURL: baseURL,
		key:     key,
		model:   modelName,
	}, nil
}

func (m *GoogleClient) Call(ctx context.Context, prompt string, options ...llms.CallOption) (string, error) {
	r, err := m.GenerateContent(ctx, []llms.MessageContent{llms.TextParts(llms.ChatMessageTypeHuman, prompt)}, options...)
	if err != nil {
		return "", err
	}
	return r.Choices[0].Content, nil
}

func (m *GoogleClient) SupportsReasoning() bool { return true }

// ValidateGeneration refuses what no Gemini model has. A model record's
// reasoning_efforts says which of the others one model has.
func (m *GoogleClient) ValidateGeneration(config GenerationConfig) error {
	switch config.ReasoningEffort {
	case "none", "max":
		return fmt.Errorf("reasoning_effort %q is not available for Gemini models", config.ReasoningEffort)
	}
	return nil
}

type googleRequest struct {
	Model string `json:"model"`
	// Store has no omitempty: a missing value means true.
	Store             bool                 `json:"store"`
	SystemInstruction string               `json:"system_instruction,omitempty"`
	Input             []any                `json:"input"`
	Tools             []googleTool         `json:"tools,omitempty"`
	ResponseFormat    map[string]any       `json:"response_format,omitempty"`
	GenerationConfig  googleGenerationConf `json:"generation_config,omitzero"`
}

type googleGenerationConf struct {
	ThinkingLevel   string `json:"thinking_level,omitempty"`
	MaxOutputTokens int    `json:"max_output_tokens,omitempty"`
	ToolChoice      any    `json:"tool_choice,omitempty"`
}

type googleTool struct {
	Type        string         `json:"type"`
	Name        string         `json:"name"`
	Description string         `json:"description,omitempty"`
	Parameters  map[string]any `json:"parameters"`
}

// googleStep is a step that this client writes, or the fields it reads of one.
type googleStep struct {
	Type      string          `json:"type"`
	Content   []googleContent `json:"content,omitempty"`
	ID        string          `json:"id,omitempty"`
	CallID    string          `json:"call_id,omitempty"`
	Name      string          `json:"name,omitempty"`
	Arguments json.RawMessage `json:"arguments,omitempty"`
	Result    any             `json:"result,omitempty"`
}

type googleInteraction struct {
	ID     string            `json:"id"`
	Status string            `json:"status"`
	Steps  []json.RawMessage `json:"steps"`
	Usage  struct {
		Input    int `json:"total_input_tokens"`
		Output   int `json:"total_output_tokens"`
		Thoughts int `json:"total_thought_tokens"`
		Cached   int `json:"total_cached_tokens"`
	} `json:"usage"`
	Error  *googleError  `json:"error"`
	Errors []googleError `json:"errors"`
}

// GoogleUsage is the token record, with the names the other providers use.
// OutputTokens includes ThoughtTokens, as it does for them.
type GoogleUsage struct {
	InputTokens       int `json:"input_tokens"`
	CachedInputTokens int `json:"cached_input_tokens"`
	OutputTokens      int `json:"output_tokens"`
	ThoughtTokens     int `json:"thought_tokens"`
}

func (m *GoogleClient) GenerateContent(ctx context.Context, messages []llms.MessageContent, options ...llms.CallOption) (*llms.ContentResponse, error) {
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
		return nil, errors.New("Gemini conversation history changed during invocation")
	}
	system, steps, err := googleInput(s.googleSystem, s.googleSteps, messages[len(s.messages):])
	if err != nil {
		return nil, err
	}

	var opts llms.CallOptions
	for _, opt := range options {
		opt(&opts)
	}
	request, err := m.googleRequest(s.config, opts)
	if err != nil {
		return nil, err
	}
	request.SystemInstruction = strings.Join(system, "\n\n")
	request.Input = steps

	response, err := m.send(ctx, request)
	if err != nil {
		return nil, err
	}
	usage := GoogleUsage{
		InputTokens:       response.Usage.Input,
		CachedInputTokens: response.Usage.Cached,
		OutputTokens:      response.Usage.Output + response.Usage.Thoughts,
		ThoughtTokens:     response.Usage.Thoughts,
	}
	log.Printf(
		"google interactions id=%s model=%s reasoning_effort=%s status=%s input_tokens=%d cached_input_tokens=%d output_tokens=%d thought_tokens=%d",
		response.ID, request.Model, s.config.ReasoningEffort, response.Status,
		usage.InputTokens, usage.CachedInputTokens, usage.OutputTokens, usage.ThoughtTokens,
	)

	choice, err := googleChoice(response, request.ResponseFormat != nil)
	if err != nil {
		return nil, err
	}
	choice.GenerationInfo = map[string]any{"response_id": response.ID, "usage": usage}

	// Match langgraphgo's message while retaining the steps as they were returned.
	ai := llms.MessageContent{Role: llms.ChatMessageTypeAI}
	if choice.Content != "" {
		ai.Parts = append(ai.Parts, llms.TextPart(choice.Content))
	}
	for _, call := range choice.ToolCalls {
		ai.Parts = append(ai.Parts, call)
	}
	for _, step := range response.Steps {
		steps = append(steps, step)
	}
	s.googleSystem = system
	s.googleSteps = steps
	s.messages = append(append([]llms.MessageContent{}, messages...), ai)
	return &llms.ContentResponse{Choices: []*llms.ContentChoice{choice}}, nil
}

func (m *GoogleClient) googleRequest(config GenerationConfig, opts llms.CallOptions) (*googleRequest, error) {
	if opts.StreamingFunc != nil || opts.StreamingReasoningFunc != nil || len(opts.Functions) != 0 || opts.N > 1 || opts.CandidateCount > 1 || len(opts.StopWords) > 0 ||
		opts.Temperature != 0 || opts.TopP != 0 || opts.TopK != 0 || opts.JSONMode {
		return nil, errors.New("unsupported Gemini call options")
	}
	request := &googleRequest{Model: m.model}
	if opts.Model != "" {
		request.Model = opts.Model
	}
	request.GenerationConfig.ThinkingLevel = config.ReasoningEffort
	request.GenerationConfig.MaxOutputTokens = config.MaxOutputTokens
	if opts.MaxTokens != 0 {
		request.GenerationConfig.MaxOutputTokens = opts.MaxTokens
	}
	if config.StructuredOutput != nil {
		schema, err := googleSchema(config.StructuredOutput.Schema)
		if err != nil {
			return nil, err
		}
		request.ResponseFormat = map[string]any{"type": "text", "mime_type": "application/json", "schema": schema}
	}

	strict, known := false, map[string]bool{}
	for _, tool := range opts.Tools {
		if tool.Type != "function" || tool.Function == nil {
			return nil, fmt.Errorf("unsupported Gemini tool type %q", tool.Type)
		}
		parameters, err := googleSchema(tool.Function.Parameters)
		if err != nil {
			return nil, fmt.Errorf("tool %q: %w", tool.Function.Name, err)
		}
		if len(parameters) == 0 {
			parameters = map[string]any{"type": "object", "properties": map[string]any{}}
		}
		request.Tools = append(request.Tools, googleTool{
			Type:        "function",
			Name:        tool.Function.Name,
			Description: tool.Function.Description,
			Parameters:  parameters,
		})
		known[tool.Function.Name] = true
		strict = strict || tool.Function.Strict
	}
	if strict {
		request.GenerationConfig.ToolChoice = "validated"
	}

	switch choice := opts.ToolChoice.(type) {
	case nil:
	case string:
		switch choice {
		case "", "auto":
		case "none":
			request.GenerationConfig.ToolChoice = "none"
		default:
			return nil, fmt.Errorf("unsupported Gemini tool choice %q", choice)
		}
	case llms.ToolChoice:
		if choice.Type != "function" || choice.Function == nil {
			return nil, errors.New("invalid Gemini tool choice")
		}
		if !known[choice.Function.Name] {
			return nil, fmt.Errorf("Gemini tool choice names unknown tool %q", choice.Function.Name)
		}
		request.GenerationConfig.ToolChoice = map[string]any{
			"allowed_tools": map[string]any{"mode": "any", "tools": []string{choice.Function.Name}},
		}
	default:
		return nil, fmt.Errorf("unsupported Gemini tool choice %T", choice)
	}
	return request, nil
}

// googleSchema copies a JSON schema. Google documents enum values as strings and
// numbers only, so a nullable enum becomes a union with null.
func googleSchema(value any) (map[string]any, error) {
	schema, err := jsonObject(value)
	if err != nil {
		return nil, err
	}
	prepareGoogleSchema(schema)
	return schema, nil
}

func prepareGoogleSchema(schema map[string]any) {
	if properties, ok := schema["properties"].(map[string]any); ok {
		for _, property := range properties {
			if child, ok := property.(map[string]any); ok {
				prepareGoogleSchema(child)
			}
		}
	}
	if items, ok := schema["items"].(map[string]any); ok {
		prepareGoogleSchema(items)
	}
	// Worker schemas only have enums of strings.
	if values := splitNullableEnum(schema); values != nil {
		values["type"] = "string"
	}
}

func (m *GoogleClient) send(ctx context.Context, payload *googleRequest) (*googleInteraction, error) {
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, errors.New("Gemini request could not be encoded")
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, m.baseURL+"/v1/interactions", bytes.NewReader(body))
	if err != nil {
		return nil, errors.New("Gemini request could not be created")
	}
	for name, value := range googleHeaders(m.key) {
		request.Header.Set(name, value)
	}
	request.Header.Set("Content-Type", "application/json")

	reply, err := m.http.Do(request)
	if err != nil {
		return nil, err
	}
	defer reply.Body.Close()
	data, err := io.ReadAll(io.LimitReader(reply.Body, googleMaxResponseBytes))
	if err != nil {
		return nil, err
	}
	if reply.StatusCode < 200 || reply.StatusCode > 299 {
		return nil, googleFailure(reply.StatusCode, data)
	}
	var response googleInteraction
	if err := json.Unmarshal(data, &response); err != nil {
		return nil, &ModelResponseError{Status: modelResponseInvalid, Message: "Google returned invalid JSON"}
	}
	switch {
	case response.Error != nil:
		return nil, googleErrorFor(0, *response.Error)
	case response.Status == "completed" || response.Status == "requires_action":
		// Faults that Google recorded on the way do not undo a finished answer.
	case len(response.Errors) > 0:
		return nil, googleErrorFor(0, response.Errors[0])
	case response.Status == "failed":
		return nil, googleErrorFor(0, googleError{})
	}
	return &response, nil
}

func googleChoice(response *googleInteraction, structured bool) (*llms.ContentChoice, error) {
	invalid := func(message string) error {
		return &ModelResponseError{Status: modelResponseInvalid, Message: message}
	}
	switch response.Status {
	case "completed", "requires_action":
	case "incomplete", "requires_continuation", "cancelled", "in_progress":
		return nil, &ModelResponseError{Status: modelResponseIncomplete, Message: fmt.Sprintf("Gemini response is incomplete (%s)", response.Status)}
	default:
		return nil, invalid("Gemini returned an unknown status")
	}
	choice := &llms.ContentChoice{StopReason: "stop"}
	for _, raw := range response.Steps {
		var step googleStep
		if err := json.Unmarshal(raw, &step); err != nil {
			return nil, invalid("Gemini step could not be read")
		}
		switch step.Type {
		case "thought":
		case "model_output":
			if structured {
				// The last output holds the JSON.
				choice.Content = ""
			}
			for _, content := range step.Content {
				if content.Type != "text" {
					return nil, invalid("unsupported Gemini output content")
				}
				choice.Content += content.Text
			}
		case "function_call":
			if step.ID == "" || step.Name == "" || !json.Valid(step.Arguments) {
				return nil, invalid("invalid Gemini tool call")
			}
			choice.ToolCalls = append(choice.ToolCalls, llms.ToolCall{ID: step.ID, Type: "function", FunctionCall: &llms.FunctionCall{Name: step.Name, Arguments: string(step.Arguments)}})
		default:
			return nil, invalid("unsupported Gemini output step")
		}
	}
	if (len(choice.ToolCalls) > 0) != (response.Status == "requires_action") {
		return nil, invalid("Gemini tool calls do not match the status")
	}
	if choice.Content == "" && len(choice.ToolCalls) == 0 {
		return nil, invalid("Gemini returned no text or tool calls")
	}
	if len(choice.ToolCalls) > 0 {
		choice.StopReason = "tool_calls"
	}
	return choice, nil
}

// googleInput appends messages to the steps already sent. Earlier steps are
// never edited, because the model's thoughts belong to them.
func googleInput(system []string, sent []any, messages []llms.MessageContent) ([]string, []any, error) {
	steps := append([]any{}, sent...)
	toolNames := map[string]string{}
	for _, step := range sent {
		if raw, ok := step.(json.RawMessage); ok {
			var call googleStep
			if json.Unmarshal(raw, &call) == nil && call.Type == "function_call" {
				toolNames[call.ID] = call.Name
			}
		}
	}
	userTurn := false
	for _, message := range messages {
		if message.Role == llms.ChatMessageTypeSystem {
			if len(steps) > 0 {
				return nil, nil, errors.New("Gemini system messages must come first")
			}
			for _, part := range message.Parts {
				text, ok := part.(llms.TextContent)
				if !ok {
					return nil, nil, fmt.Errorf("unsupported Gemini system part %T", part)
				}
				if strings.TrimSpace(text.Text) != "" {
					system = append(system, text.Text)
				}
			}
			continue
		}
		added, err := googleSteps(message, toolNames)
		if err != nil {
			return nil, nil, err
		}
		if len(added) > 0 {
			steps = append(steps, added...)
			userTurn = message.Role != llms.ChatMessageTypeAI
		}
	}
	if len(steps) == 0 {
		return nil, nil, errors.New("Gemini request has no messages")
	}
	if !userTurn {
		// The current models refuse a request that ends with the model's turn.
		steps = append(steps, googleStep{Type: "user_input", Content: []googleContent{googleText(continuePrompt)}})
	}
	return system, steps, nil
}

func googleSteps(message llms.MessageContent, toolNames map[string]string) ([]any, error) {
	stepType := "user_input"
	switch message.Role {
	case llms.ChatMessageTypeHuman, llms.ChatMessageTypeTool:
	case llms.ChatMessageTypeAI:
		stepType = "model_output"
	default:
		return nil, fmt.Errorf("unsupported Gemini message role %q", message.Role)
	}
	var content []googleContent
	var calls []any
	for _, part := range message.Parts {
		switch p := part.(type) {
		case llms.TextContent:
			if message.Role == llms.ChatMessageTypeTool {
				return nil, errors.New("tool output requires a call ID")
			}
			if strings.TrimSpace(p.Text) != "" {
				content = append(content, googleText(p.Text))
			}
		case llms.ImageURLContent:
			if message.Role != llms.ChatMessageTypeHuman {
				return nil, errors.New("invalid Gemini image input")
			}
			image, err := googleImage(p.URL)
			if err != nil {
				return nil, &ModelResponseError{Status: modelInputUnsupported, Message: err.Error()}
			}
			content = append(content, image)
		case llms.ToolCall:
			if message.Role != llms.ChatMessageTypeAI || p.ID == "" || p.FunctionCall == nil || !json.Valid([]byte(p.FunctionCall.Arguments)) {
				return nil, errors.New("invalid Gemini tool call history")
			}
			toolNames[p.ID] = p.FunctionCall.Name
			calls = append(calls, googleStep{Type: "function_call", ID: p.ID, Name: p.FunctionCall.Name, Arguments: json.RawMessage(p.FunctionCall.Arguments)})
		case llms.ToolCallResponse:
			name := p.Name
			if name == "" {
				name = toolNames[p.ToolCallID]
			}
			if message.Role != llms.ChatMessageTypeTool || p.ToolCallID == "" || name == "" {
				return nil, errors.New("invalid Gemini tool result")
			}
			calls = append(calls, googleStep{Type: "function_result", CallID: p.ToolCallID, Name: name, Result: []any{map[string]string{"type": "text", "text": p.Content}}})
		default:
			return nil, fmt.Errorf("unsupported Gemini input part %T", part)
		}
	}
	if len(content) > 0 {
		calls = append([]any{googleStep{Type: stepType, Content: content}}, calls...)
	}
	return calls, nil
}
