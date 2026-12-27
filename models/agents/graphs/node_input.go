package graphs

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"strings"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
	"github.com/arcnem-ai/arcnem-vision/models/shared/imageutil"
	"github.com/tmc/langchaingo/llms"
)

const (
	serviceImageMaxBytes     = 8 * 1024 * 1024
	serviceImageMaxDimension = 2048
)

type nodeInputConfig struct {
	InputMode   string `json:"input_mode"`
	InputPrompt string `json:"input_prompt"`
}

func parseNodeInputConfig(configJSON string) (nodeInputConfig, error) {
	var cfg nodeInputConfig
	if err := json.Unmarshal([]byte(configJSON), &cfg); err != nil {
		return nodeInputConfig{}, err
	}
	return cfg, nil
}

func buildHumanInputMessage(ctx context.Context, input string, cfg nodeInputConfig, defaultPrompt string) (llms.MessageContent, error) {
	mode := strings.ToLower(strings.TrimSpace(cfg.InputMode))
	prompt := strings.TrimSpace(cfg.InputPrompt)
	if prompt == "" {
		prompt = defaultPrompt
	}

	// Without a mode, the input is an image when it is the link of one of the run's
	// pictures. Any other link is text.
	isImage := mode == "image_url"
	var dataURL string
	var err error
	if mode == "" {
		var signedURL string
		if signedURL, isImage, err = clients.SignRunImage(ctx, input); isImage {
			dataURL, err = prepareSignedImage(ctx, signedURL)
		}
	} else if isImage && strings.TrimSpace(input) != "" {
		dataURL, err = prepareImageDataURL(ctx, input)
	}
	if err != nil {
		return llms.MessageContent{}, err
	}
	if isImage {
		parts := make([]llms.ContentPart, 0, 2)
		if dataURL != "" {
			parts = append(parts, llms.ImageURLPart(dataURL))
		}
		if prompt != "" {
			parts = append(parts, llms.TextPart(prompt))
		}
		if len(parts) == 0 {
			parts = append(parts, llms.TextPart(defaultPrompt))
		}
		return llms.MessageContent{
			Role:  llms.ChatMessageTypeHuman,
			Parts: parts,
		}, nil
	}

	parts := make([]llms.ContentPart, 0, 2)
	if prompt != "" {
		parts = append(parts, llms.TextPart(prompt))
	}
	if strings.TrimSpace(input) != "" {
		parts = append(parts, llms.TextPart(input))
	}
	if len(parts) == 0 {
		parts = append(parts, llms.TextPart(defaultPrompt))
	}
	return llms.MessageContent{
		Role:  llms.ChatMessageTypeHuman,
		Parts: parts,
	}, nil
}

// prepareImageDataURL downloads, resizes and encodes the picture of the run that
// link names, with the service limits. State can hold any link, so only the
// address that is signed here is opened.
func prepareImageDataURL(ctx context.Context, link string) (string, error) {
	imageURL, found, err := clients.SignRunImage(ctx, link)
	if err != nil {
		return "", err
	}
	if !found {
		return "", fmt.Errorf("the image input is not a picture of this run")
	}
	return prepareSignedImage(ctx, imageURL)
}

// prepareSignedImage is prepareImageDataURL for an address that SignRunImage gave.
func prepareSignedImage(ctx context.Context, imageURL string) (string, error) {
	prepared, err := imageutil.PrepareImageForService(ctx, imageURL, imageutil.PrepareOptions{
		MaxBytes:     serviceImageMaxBytes,
		MaxDimension: serviceImageMaxDimension,
		Upright:      true,
	})
	if err != nil {
		return "", fmt.Errorf("failed to optimize image input: %w", err)
	}
	dataURL := prepared.DataURL()
	if dataURL == "" {
		return "", fmt.Errorf("optimized image data url is empty")
	}
	log.Printf(
		"graph image optimized original_bytes=%d final_bytes=%d original_size=%dx%d final_size=%dx%d reencoded=%t original_content_type=%q",
		prepared.OriginalBytes,
		prepared.FinalBytes,
		prepared.OriginalWidth,
		prepared.OriginalHeight,
		prepared.FinalWidth,
		prepared.FinalHeight,
		prepared.Reencoded,
		prepared.OriginalContentType,
	)
	return dataURL, nil
}
