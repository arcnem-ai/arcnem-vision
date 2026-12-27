package inference

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"strings"
	"time"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
)

const (
	replicateDefaultTimeout         = 3 * time.Minute
	replicatePredictionPollInterval = 1500 * time.Millisecond

	// Replicate holds the request that starts a job for up to a minute, so a fast
	// model answers at once. It must answer before the call's own deadline, or the
	// name of the job is lost.
	replicateLongestWait = time.Minute
	replicateWaitMargin  = 5 * time.Second
	// The shortest Cancel-After that Replicate accepts.
	replicateShortestLife = 5 * time.Second
)

// replicateModel runs one model row. The input fields are in its config.
type replicateModel struct {
	client        *replicateClient
	predictionURL string
	config        callConfig
	// billsSeconds is true for a community model. What Replicate bills for its
	// official models, which have no version, depends on the model.
	billsSeconds  bool
	imageField    string
	inputDefaults map[string]any
}

func newReplicateModel(model *dbmodels.Model, defaultTimeout time.Duration) (*replicateModel, error) {
	var config struct {
		InputImageField string         `json:"input_image_field"`
		InputDefaults   map[string]any `json:"input_defaults"`
	}
	if err := decodeConfig(model, &config); err != nil {
		return nil, err
	}
	call, err := readCallConfig(model, defaultTimeout)
	if err != nil {
		return nil, err
	}
	owner, slug, err := splitReplicateModelName(model.Name)
	if err != nil {
		return nil, err
	}
	predictionURL := replicateAPIURL + "/models/" + url.PathEscape(owner) + "/" + url.PathEscape(slug)
	// A model without a version is one of Replicate's official models.
	version := strings.TrimSpace(model.Version)
	if version != "" {
		predictionURL += "/versions/" + url.PathEscape(version)
	}
	client, err := newReplicateClient()
	if err != nil {
		return nil, err
	}
	imageField := config.InputImageField
	if strings.TrimSpace(imageField) == "" {
		imageField = "image"
	}
	return &replicateModel{
		client:        client,
		predictionURL: predictionURL + "/predictions",
		config:        call,
		billsSeconds:  version != "",
		imageField:    imageField,
		inputDefaults: config.InputDefaults,
	}, nil
}

// runOnImage uploads the image, runs the model and deletes the upload. It also
// returns the input that the model got, without the image.
func (m *replicateModel) runOnImage(ctx context.Context, image Image, params map[string]any) (any, map[string]any, CallInfo, error) {
	input := make(map[string]any, len(m.inputDefaults)+len(params)+1)
	maps.Copy(input, m.inputDefaults)
	maps.Copy(input, params)

	remove := func() {}
	defer func() { remove() }()
	output, info, err := m.withinTimeout(ctx, func(ctx context.Context, info *CallInfo) (any, error) {
		fileURL, removeFile, err := m.client.uploadImage(ctx, info, image)
		if err != nil {
			return nil, err
		}
		remove = removeFile
		input[m.imageField] = fileURL
		return m.predict(ctx, info, input)
	})
	if err != nil {
		return nil, nil, info, err
	}
	delete(input, m.imageField)
	return output, input, info, nil
}

// run runs the model on an input without an image.
func (m *replicateModel) run(ctx context.Context, input map[string]any) (any, CallInfo, error) {
	return m.withinTimeout(ctx, func(ctx context.Context, info *CallInfo) (any, error) {
		return m.predict(ctx, info, input)
	})
}

// withinTimeout gives a call its time limit and measures it.
func (m *replicateModel) withinTimeout(ctx context.Context, call func(context.Context, *CallInfo) (any, error)) (any, CallInfo, error) {
	info := CallInfo{Attempts: 1}
	callCtx, cancel := context.WithTimeout(ctx, m.config.timeout)
	defer cancel()
	startedAt := time.Now()
	output, err := call(callCtx, &info)
	info.Duration = time.Since(startedAt)
	switch {
	case err == nil:
		return output, info, nil
	case errors.Is(ctx.Err(), context.Canceled):
		return nil, info, &callError{codeCanceled, fmt.Errorf("the call was canceled: %w", ctx.Err())}
	case callCtx.Err() != nil:
		return nil, info, &callError{codeTimeout, fmt.Errorf("replicate did not finish within %s: %w", info.Duration.Round(time.Second), context.DeadlineExceeded)}
	}
	return nil, info, err
}

// predict starts one job and waits for it. Once Replicate accepted the job, only
// its status is asked for again.
func (m *replicateModel) predict(ctx context.Context, info *CallInfo, input map[string]any) (any, error) {
	body, err := json.Marshal(map[string]any{"input": input})
	if err != nil {
		return nil, fmt.Errorf("failed to marshal replicate request: %w", err)
	}
	deadline, _ := ctx.Deadline()
	left := time.Until(deadline)
	prediction, err := m.client.send(ctx, info, replicateRequest{
		method: http.MethodPost,
		url:    m.predictionURL,
		body:   body,
		header: map[string]string{
			"Prefer": fmt.Sprintf("wait=%d", wholeSeconds(min(left-replicateWaitMargin, replicateLongestWait), time.Second)),
			// Replicate stops the job itself when nobody waits for it any more, also
			// when its name was lost.
			"Cancel-After": fmt.Sprintf("%ds", wholeSeconds(left, replicateShortestLife)),
		},
	})
	if err != nil {
		return nil, err
	}
	for {
		m.note(info, prediction)
		status := asString(prediction["status"])
		waiting := status == "starting" || status == "processing" || status == "queued"
		switch {
		case status == "aborted":
			return nil, &callError{codeTimeout, errors.New("replicate did not start the prediction in time")}
		case status == "canceled" || status == "cancelled":
			return nil, &callError{codeCanceled, errors.New("the prediction was canceled at replicate")}
		case prediction["error"] != nil || !waiting && status != "succeeded" && status != "":
			reason := providerText(asString(prediction["error"]))
			if reason == "" {
				reason = "no details"
			}
			return nil, &callError{codeModelFailed, fmt.Errorf("replicate prediction status=%q: %s", providerText(status), reason)}
		case !waiting:
			output, ok := prediction["output"]
			if !ok {
				return nil, InvalidAnswer(errors.New("replicate response missing output"))
			}
			return output, nil
		}

		if info.RequestID == "" {
			return nil, InvalidAnswer(fmt.Errorf("replicate prediction status=%q has no id to ask for", status))
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(replicatePredictionPollInterval):
		}
		if prediction, err = m.client.send(ctx, info, replicateRequest{
			method: http.MethodGet,
			url:    replicateAPIURL + "/predictions/" + url.PathEscape(info.RequestID),
		}); err != nil {
			return nil, err
		}
	}
}

// note takes from a prediction what the record of the call needs.
func (m *replicateModel) note(info *CallInfo, prediction map[string]any) {
	if id := asString(prediction["id"]); id != "" {
		info.RequestID = id
	}
	created, createdErr := time.Parse(time.RFC3339, asString(prediction["created_at"]))
	started, startedErr := time.Parse(time.RFC3339, asString(prediction["started_at"]))
	if createdErr == nil && startedErr == nil {
		queue := max(0, started.Sub(created))
		info.Queue = &queue
	}
	// Replicate does not charge for a public model that failed.
	metrics, _ := prediction["metrics"].(map[string]any)
	if seconds, ok := metrics["predict_time"].(float64); ok && m.billsSeconds && asString(prediction["status"]) == "succeeded" {
		m.config.bill(info, "second", seconds)
	}
}

func wholeSeconds(value time.Duration, least time.Duration) int {
	return int(max(value.Round(time.Second), least).Seconds())
}

func splitReplicateModelName(modelName string) (string, string, error) {
	parts := strings.Split(strings.TrimSpace(modelName), "/")
	if len(parts) != 2 {
		return "", "", fmt.Errorf("invalid replicate model name %q", modelName)
	}
	if strings.TrimSpace(parts[0]) == "" || strings.TrimSpace(parts[1]) == "" {
		return "", "", fmt.Errorf("invalid replicate model name %q", modelName)
	}
	return parts[0], parts[1], nil
}
