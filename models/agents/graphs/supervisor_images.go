package graphs

import (
	"context"
	"fmt"
	"net/url"
	"strings"
	"sync"

	"github.com/tmc/langchaingo/llms"
)

// supervisorImages holds the prepared images of one graph run outside its state.
// Every state value is recorded with the run and must fit the checkpoint limit, so
// the shared "messages" carry a reference and each model call gets the image back.
// Keeping the bytes, not only the link, means that a long run does not need the
// link again after it has expired. A process that continues a run starts without
// the bytes and prepares them once more from the supervisors' inputs.
type supervisorImages struct {
	// inputKeys are the state keys that the graph's supervisors read.
	inputKeys []string

	mu       sync.Mutex
	dataURLs map[string]string
}

func newSupervisorImages(supervisors map[string]*supervisorInfo) *supervisorImages {
	images := &supervisorImages{dataURLs: make(map[string]string)}
	for _, supervisor := range supervisors {
		if key := supervisor.snapshotNode.Node.InputKey; key != nil {
			images.inputKeys = append(images.inputKeys, *key)
		}
	}
	return images
}

// imageReference returns an image URL without its query, which can hold a
// signature and differs between the attempts of a run.
func imageReference(sourceURL string) (string, error) {
	source, err := url.Parse(strings.TrimSpace(sourceURL))
	if err != nil {
		return "", fmt.Errorf("invalid image url")
	}
	return (&url.URL{Scheme: source.Scheme, Host: source.Host, Path: source.Path}).String(), nil
}

// store keeps the message's image and returns the message with a reference to it.
func (s *supervisorImages) store(sourceURL string, message llms.MessageContent) (llms.MessageContent, error) {
	return mapMessageImages(message, func(dataURL string) (string, error) {
		reference, err := imageReference(sourceURL)
		if err != nil {
			return "", err
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		s.dataURLs[reference] = dataURL
		return reference, nil
	})
}

// load returns the state's messages with every image reference replaced by its
// image. The state stays unchanged.
func (s *supervisorImages) load(ctx context.Context, state map[string]any) ([]llms.MessageContent, error) {
	messages, err := loadStateMessages(state, "messages")
	if err != nil {
		return nil, err
	}
	loaded := make([]llms.MessageContent, len(messages))
	for i, message := range messages {
		loaded[i], err = mapMessageImages(message, func(reference string) (string, error) {
			return s.image(ctx, state, reference)
		})
		if err != nil {
			return nil, err
		}
	}
	return loaded, nil
}

// image returns the held image, or prepares it from the input it came from. The
// lock covers the download, so parallel nodes share one.
func (s *supervisorImages) image(ctx context.Context, state map[string]any, reference string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if dataURL, ok := s.dataURLs[reference]; ok {
		return dataURL, nil
	}
	for _, key := range s.inputKeys {
		input, ok := state[key].(string)
		if !ok {
			continue
		}
		if inputReference, err := imageReference(input); err != nil || inputReference != reference {
			continue
		}
		dataURL, err := prepareImageDataURL(ctx, input)
		if err != nil {
			return "", err
		}
		s.dataURLs[reference] = dataURL
		return dataURL, nil
	}
	return "", fmt.Errorf("a message image is not held and belongs to no input of the run")
}

func mapMessageImages(message llms.MessageContent, mapURL func(string) (string, error)) (llms.MessageContent, error) {
	parts := make([]llms.ContentPart, len(message.Parts))
	for i, part := range message.Parts {
		if image, ok := part.(llms.ImageURLContent); ok {
			mapped, err := mapURL(image.URL)
			if err != nil {
				return llms.MessageContent{}, err
			}
			image.URL = mapped
			part = image
		}
		parts[i] = part
	}
	message.Parts = parts
	return message, nil
}
