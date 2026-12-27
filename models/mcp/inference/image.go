package inference

import (
	"context"
	"fmt"
	"log"
	"time"

	"github.com/arcnem-ai/arcnem-vision/models/shared/imageutil"
)

const (
	imageMaxBytes         = 8 * 1024 * 1024
	imageMaxDimension     = 2048
	imageMaxDownloadBytes = 128 * 1024 * 1024
)

// Image is a prepared image. Name labels it at the provider and in logs.
type Image struct {
	Name     string
	Data     []byte
	MIMEType string
	// Width and Height are 0 when the size cannot be read.
	Width, Height int
	// Turned is true for a photo that could not be made upright. Places in it do
	// not fit what a viewer shows.
	Turned bool
}

// PrepareImage downloads an image and fits it to what the models accept. Every
// image job uses it, so a limit set here applies to all of them.
func PrepareImage(ctx context.Context, name string, imageURL string) (Image, error) {
	startedAt := time.Now()
	prepared, err := imageutil.PrepareImageForService(ctx, imageURL, imageutil.PrepareOptions{
		MaxBytes:         imageMaxBytes,
		MaxDimension:     imageMaxDimension,
		MaxDownloadBytes: imageMaxDownloadBytes,
		Upright:          true,
	})
	if err != nil {
		return Image{}, fmt.Errorf("failed to prepare the image after %d ms: %w", time.Since(startedAt).Milliseconds(), err)
	}
	log.Printf(
		"inference image prepared name=%s original_bytes=%d final_bytes=%d original_size=%dx%d final_size=%dx%d reencoded=%t original_content_type=%q duration_ms=%d",
		name,
		prepared.OriginalBytes,
		prepared.FinalBytes,
		prepared.OriginalWidth,
		prepared.OriginalHeight,
		prepared.FinalWidth,
		prepared.FinalHeight,
		prepared.Reencoded,
		prepared.OriginalContentType,
		time.Since(startedAt).Milliseconds(),
	)
	return Image{
		Name: name, Data: prepared.Data, MIMEType: prepared.MIMEType,
		Width: prepared.FinalWidth, Height: prepared.FinalHeight,
		Turned: prepared.Turned,
	}, nil
}
