// TypeSafe System One adapter, for the Jev decision models.
//
// Confirmed on 2026-12-23 from https://docs.typesafe.ai (models.md,
// api/system-one.md, images.md, api/errors.md and model-jaggedness.md):
//
//   - POST /v1/systemone with a Bearer key, `model`, `state` (string, object or
//     array), `questions` (an object keyed by name) and optional `assets`.
//   - `noul` {instructions} answers {noul: probability of yes} and has no
//     confidence. `choice` has `criteria` {name: description or null}, 1 to 255,
//     and answers {choice, confidence, probabilities by name}. `score` has
//     `criteria` [description, lowest first], 1 to 10, and answers {score,
//     confidence, legend, probabilities by level index}. `box` answers with
//     coordinates; decision nodes do not ask it yet.
//   - The response has `model` (the version that answered), `answers` and
//     `usage` {input_tokens, output_tokens}. There are no cache counts.
//   - An image is an entry in `assets`, {type, format, data_base64}, and its key
//     stands where the image belongs. It needs the header
//     `TypeSafe-Danger-Zone-Images: true`.
//   - Images: still PNG or JPEG, 280 to 1568 pixels per side, 16 MiB each. EXIF
//     orientation is ignored. The API never resizes. A body is at most 32 MiB.
//   - Errors are {"detail": ...}: a string or object for 400, a list of
//     {loc, msg, type, input} for 422. `msg` and `input` can echo the request.
//   - 429 is the rate limit and 529 means overloaded.
//
// Not confirmed: where a 400 puts its code (`max_tokens_exceeded`), and the
// body of a 401 or 429.
package clients

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"maps"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/arcnem-ai/arcnem-vision/models/agents/enums"
	"github.com/arcnem-ai/arcnem-vision/models/shared/imageutil"
	"github.com/google/uuid"
)

const (
	typeSafeDefaultBaseURL = "https://api.typesafe.ai"
	typeSafeImagesHeader   = "TypeSafe-Danger-Zone-Images"
	typeSafeMaxBodyBytes   = 32 * 1024 * 1024

	typeSafeImageMinSide  = 280
	typeSafeImageMaxSide  = 1568
	typeSafeImageMaxBytes = 16 * 1024 * 1024

	typeSafeNoul = "noul"
)

type TypeSafeDecider struct {
	apiKey     string
	model      string
	baseURL    string
	httpClient *http.Client
}

func newTypeSafeDecider(modelName string, baseURL string) (*TypeSafeDecider, error) {
	key, err := requireAPIKey(enums.ModelProviderTypeSafe)
	if err != nil {
		return nil, err
	}
	if baseURL == "" {
		baseURL = typeSafeDefaultBaseURL
	}
	return &TypeSafeDecider{
		apiKey:     key,
		model:      modelName,
		baseURL:    strings.TrimRight(baseURL, "/"),
		httpClient: &http.Client{Timeout: decisionTimeout},
	}, nil
}

// orderedObject keeps the order of its fields. Jev leans toward the first
// option, so the order a person chose must reach the model; a Go map would
// sort the options by name.
type orderedObject []orderedField

type orderedField struct {
	Key   string
	Value any
}

func (o orderedObject) MarshalJSON() ([]byte, error) {
	var out bytes.Buffer
	out.WriteByte('{')
	for index, field := range o {
		if index > 0 {
			out.WriteByte(',')
		}
		key, err := json.Marshal(field.Key)
		if err != nil {
			return nil, err
		}
		value, err := json.Marshal(field.Value)
		if err != nil {
			return nil, err
		}
		out.Write(key)
		out.WriteByte(':')
		out.Write(value)
	}
	out.WriteByte('}')
	return out.Bytes(), nil
}

type typeSafeQuestion struct {
	Type         string `json:"type"`
	Instructions string `json:"instructions"`
	// Criteria is an orderedObject for a choice and a list for a score.
	Criteria any `json:"criteria,omitempty"`
}

type typeSafeAsset struct {
	Type       string `json:"type"`
	Format     string `json:"format"`
	DataBase64 string `json:"data_base64"`
}

type typeSafeRequest struct {
	Model     string                   `json:"model"`
	State     orderedObject            `json:"state"`
	Questions orderedObject            `json:"questions"`
	Assets    map[string]typeSafeAsset `json:"assets,omitempty"`
}

type typeSafeAnswer struct {
	Type          string             `json:"type"`
	Noul          *float64           `json:"noul"`
	Choice        string             `json:"choice"`
	Score         *float64           `json:"score"`
	Confidence    *float64           `json:"confidence"`
	Probabilities map[string]float64 `json:"probabilities"`
}

type typeSafeResponse struct {
	Model   string                    `json:"model"`
	Answers map[string]typeSafeAnswer `json:"answers"`
	Usage   struct {
		InputTokens int `json:"input_tokens"`
	} `json:"usage"`
}

func (d *TypeSafeDecider) Decide(ctx context.Context, request DecisionRequest) (*DecisionResult, error) {
	mapped, err := d.buildRequest(request)
	if err != nil {
		return nil, err
	}
	body, err := json.Marshal(mapped)
	if err != nil {
		return nil, fmt.Errorf("decision request could not be encoded")
	}
	if len(body) > typeSafeMaxBodyBytes {
		return nil, &DecisionInputError{Reason: "the request is over Jev's limit of 32 MiB"}
	}
	var headers map[string]string
	if len(mapped.Assets) > 0 {
		headers = map[string]string{typeSafeImagesHeader: "true"}
	}
	responseBody, err := postDecision(ctx, d.httpClient, d.baseURL+"/v1/systemone", d.apiKey, headers, body, typeSafeErrorCode)
	if err != nil {
		return nil, err
	}
	var decoded typeSafeResponse
	if err := json.Unmarshal(responseBody, &decoded); err != nil {
		return nil, &DecisionResponseError{Reason: "response body is not valid JSON"}
	}
	return mapTypeSafeResponse(request.Questions, decoded)
}

func (d *TypeSafeDecider) buildRequest(request DecisionRequest) (*typeSafeRequest, error) {
	mapped := &typeSafeRequest{Model: d.model}
	addState := func(key string, value any) {
		mapped.State = append(mapped.State, orderedField{Key: key, Value: value})
	}
	if instructions := strings.TrimSpace(request.Instructions); instructions != "" {
		addState("context", instructions)
	}
	if request.Text != "" {
		addState("text", request.Text)
	}
	if request.ImageDataURL != "" {
		asset, err := typeSafeImage(request.ImageDataURL)
		if err != nil {
			return nil, err
		}
		// A new UUID cannot occur in the input or in a question by accident.
		reference := uuid.NewString()
		mapped.Assets = map[string]typeSafeAsset{reference: *asset}
		addState("image", reference)
	}
	if len(request.JSON) > 0 {
		addState("data", request.JSON)
	}

	for _, question := range request.Questions {
		wire := typeSafeQuestion{Type: question.Type, Instructions: question.Instructions}
		switch question.Type {
		case DecisionQuestionPredicate:
			wire.Type = typeSafeNoul
		case DecisionQuestionChoice:
			criteria := orderedObject{}
			for _, choice := range question.Choices {
				field := orderedField{Key: choice.Value}
				if choice.Description != "" {
					field.Value = choice.Description
				}
				criteria = append(criteria, field)
			}
			wire.Criteria = criteria
		case DecisionQuestionScore:
			criteria := make([]string, 0, len(question.Levels))
			for _, level := range question.Levels {
				text := level.Value
				if level.Description != "" {
					text += ": " + level.Description
				}
				criteria = append(criteria, text)
			}
			wire.Criteria = criteria
		default:
			return nil, &DecisionInputError{Reason: "Jev questions must be predicate, choice or score"}
		}
		mapped.Questions = append(mapped.Questions, orderedField{Key: question.Name, Value: wire})
	}
	return mapped, nil
}

// typeSafeImage fits a copy of the image to Jev's limits. It scales down and
// converts, but never scales up: added pixels would hide that the image is too
// small to judge.
func typeSafeImage(dataURL string) (*typeSafeAsset, error) {
	header, encoded, found := strings.Cut(strings.TrimPrefix(dataURL, "data:"), ",")
	mediaType, isBase64 := strings.CutSuffix(header, ";base64")
	if !strings.HasPrefix(dataURL, "data:") || !found || !isBase64 {
		return nil, &DecisionInputError{Reason: "Jev images must be base64 data URLs"}
	}
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return nil, &DecisionInputError{Reason: "the image is not valid base64"}
	}
	// The bytes decide the format; a content type can be wrong.
	config, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return nil, &DecisionInputError{Reason: "the image is not a PNG, JPEG or GIF that can be read"}
	}
	shortSide, longSide := min(config.Width, config.Height), max(config.Width, config.Height)
	if shortSide < typeSafeImageMinSide {
		return nil, &DecisionInputError{Reason: fmt.Sprintf(
			"the image is %dx%d pixels, and Jev needs at least %d pixels on each side",
			config.Width, config.Height, typeSafeImageMinSide)}
	}
	if longSide > typeSafeImageMaxSide && shortSide*typeSafeImageMaxSide/longSide < typeSafeImageMinSide {
		return nil, &DecisionInputError{Reason: fmt.Sprintf(
			"the image is %dx%d pixels, too long and narrow for Jev: scaled down to %d pixels, its short side is under %d",
			config.Width, config.Height, typeSafeImageMaxSide, typeSafeImageMinSide)}
	}
	prepared, err := imageutil.PrepareImageBytes(data, mediaType, imageutil.PrepareOptions{
		MaxBytes:                typeSafeImageMaxBytes,
		MaxDimension:            typeSafeImageMaxSide,
		PassthroughMaxDimension: typeSafeImageMaxSide,
		MinDimension:            typeSafeImageMinSide,
		Reencode:                (format != "png" && format != "jpeg") || imageutil.JPEGOrientation(data) != 1,
	})
	if err != nil {
		return nil, &DecisionInputError{Reason: "the image could not be fitted to Jev's limits"}
	}
	if prepared.Reencoded {
		format = "jpeg"
	}
	return &typeSafeAsset{
		Type:       "image",
		Format:     format,
		DataBase64: base64.StdEncoding.EncodeToString(prepared.Data),
	}, nil
}

func mapTypeSafeResponse(questions []DecisionQuestion, decoded typeSafeResponse) (*DecisionResult, error) {
	result := &DecisionResult{
		Model:   decoded.Model,
		Answers: make([]DecisionAnswer, 0, len(decoded.Answers)),
		Usage:   DecisionUsage{InputTokens: decoded.Usage.InputTokens},
	}
	byName := make(map[string]DecisionQuestion, len(questions))
	for _, question := range questions {
		byName[question.Name] = question
	}
	// ValidateDecisionResult reports a missing question, an unknown one and an
	// answer of the wrong type.
	for _, name := range slices.Sorted(maps.Keys(decoded.Answers)) {
		answer, question := decoded.Answers[name], byName[name]
		mapped := DecisionAnswer{Name: name, Type: answer.Type, Confidence: answer.Confidence}
		var options []DecisionOption
		key := func(index int) string { return strconv.Itoa(index) }
		switch answer.Type {
		case typeSafeNoul:
			mapped.Type = DecisionQuestionPredicate
			mapped.Probability = answer.Noul
		case DecisionQuestionChoice:
			mapped.Choice = answer.Choice
			options = question.Choices
			key = func(index int) string { return options[index].Value }
		case DecisionQuestionScore:
			mapped.Score = answer.Score
			options = question.Levels
		default:
			return nil, &DecisionResponseError{Reason: "unknown answer type"}
		}
		if question.Type == mapped.Type {
			for index, option := range options {
				if probability, ok := answer.Probabilities[key(index)]; ok {
					mapped.Probabilities = append(mapped.Probabilities, DecisionProbability{Value: option.Value, Probability: probability})
				}
			}
			if len(mapped.Probabilities) != len(answer.Probabilities) {
				return nil, &DecisionResponseError{Reason: "a probability does not belong to any option of its question"}
			}
		}
		result.Answers = append(result.Answers, mapped)
	}
	return result, nil
}

// typeSafeErrorCode reads a machine-readable code from `detail`. It never
// returns a message, which can echo request content.
func typeSafeErrorCode(body []byte) string {
	var decoded struct {
		Detail json.RawMessage `json:"detail"`
	}
	if err := json.Unmarshal(body, &decoded); err != nil {
		return ""
	}
	type errorDetail struct {
		Code string `json:"code"`
		Type string `json:"type"`
	}
	var text string
	if json.Unmarshal(decoded.Detail, &text) == nil {
		// A sentence has spaces, so only a bare code passes.
		return sanitizeDecisionErrorCode(text)
	}
	var detail errorDetail
	if json.Unmarshal(decoded.Detail, &detail) != nil {
		var list []errorDetail
		if json.Unmarshal(decoded.Detail, &list) != nil || len(list) == 0 {
			return ""
		}
		detail = list[0]
	}
	if detail.Code != "" {
		return sanitizeDecisionErrorCode(detail.Code)
	}
	return sanitizeDecisionErrorCode(detail.Type)
}
