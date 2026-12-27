package imageutil

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	_ "image/gif"
	"image/png"

	"github.com/arcnem-ai/arcnem-vision/models/shared/retry"
	"github.com/arcnem-ai/arcnem-vision/models/shared/s3"
	_ "golang.org/x/image/webp"
)

const (
	defaultMaxBytes         = 8 * 1024 * 1024
	defaultMaxDimension     = 2048
	defaultMaxDownloadBytes = 32 * 1024 * 1024
	defaultMinDimension     = 256
	defaultScaleStep        = 0.85
	maxScalePasses          = 8

	// maxPixels has room for a 50 megapixel phone sensor. Decoding takes memory
	// for every pixel, whatever the file size: up to 16 bytes, so 770 MB here.
	// Running out of it ends the process with every run in it.
	maxPixels = 8192 * 6144
)

// decoding lets one image of the process be in memory as pixels at a time, so
// the memory for it does not grow with the number of runs.
var decoding sync.Mutex

var defaultJPEGQualities = []int{85, 75, 65, 55, 45, 35}

type PrepareOptions struct {
	MaxBytes int
	// MaxDimension is the longest side of the result, whatever the file size.
	MaxDimension int
	// Reencode writes a new JPEG even when the image is within the limits, for a
	// service that does not accept its format or ignores its EXIF orientation.
	Reencode bool
	// Upright writes a new JPEG when the EXIF orientation turns the image. A model may
	// ignore the orientation, and its coordinates then do not fit what a viewer shows.
	Upright          bool
	MaxDownloadBytes int
	MinDimension     int
	ScaleStep        float64
	JPEGQualities    []int
	HTTPClient       *http.Client
	// Retry is how a download is repeated when the storage is away for a moment.
	Retry retry.Policy
}

type PreparedImage struct {
	Data                []byte
	MIMEType            string
	OriginalBytes       int
	FinalBytes          int
	OriginalWidth       int
	OriginalHeight      int
	FinalWidth          int
	FinalHeight         int
	OriginalContentType string
	Reencoded           bool
	// Turned is true when the EXIF orientation still turns the pixels in Data.
	Turned bool
}

func (p *PreparedImage) DataURL() string {
	if p == nil || len(p.Data) == 0 {
		return ""
	}
	mimeType := strings.TrimSpace(p.MIMEType)
	if mimeType == "" {
		mimeType = "application/octet-stream"
	}
	return "data:" + mimeType + ";base64," + base64.StdEncoding.EncodeToString(p.Data)
}

func PrepareImageForService(ctx context.Context, imageURL string, options PrepareOptions) (*PreparedImage, error) {
	opts := withDefaults(options)
	rawURL := strings.TrimSpace(imageURL)
	if rawURL == "" {
		return nil, fmt.Errorf("image url is empty")
	}

	parsed, err := url.Parse(rawURL)
	if err != nil {
		return nil, fmt.Errorf("invalid image url: %w", s3.DownloadError(rawURL, err))
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return nil, fmt.Errorf("unsupported image url scheme %q", parsed.Scheme)
	}

	body, contentType, err := downloadImage(ctx, rawURL, opts)
	if err != nil {
		return nil, err
	}

	return PrepareImageBytes(body, contentType, opts)
}

func PrepareImageBytes(data []byte, contentType string, options PrepareOptions) (*PreparedImage, error) {
	opts := withDefaults(options)
	if len(data) == 0 {
		return nil, fmt.Errorf("image data is empty")
	}

	detectedContentType := http.DetectContentType(data)
	mimeType := normalizeImageMIME(contentType, detectedContentType)
	originalWidth, originalHeight, err := decodeDimensions(data)
	if err != nil {
		return nil, err
	}

	oversized := max(originalWidth, originalHeight) > opts.MaxDimension
	orientation := JPEGOrientation(data)
	turned := opts.Upright && orientation != 1
	unchanged := &PreparedImage{
		Data:                cloneBytes(data),
		MIMEType:            mimeType,
		OriginalBytes:       len(data),
		FinalBytes:          len(data),
		OriginalWidth:       originalWidth,
		OriginalHeight:      originalHeight,
		FinalWidth:          originalWidth,
		FinalHeight:         originalHeight,
		OriginalContentType: mimeType,
		Reencoded:           false,
		Turned:              orientation != 1,
	}
	mayPass := len(data) <= opts.MaxBytes && !opts.Reencode
	if mayPass && !oversized && !turned {
		return unchanged, nil
	}

	decoding.Lock()
	defer decoding.Unlock()
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil && mayPass {
		// The model may still read a photo that is cut off or in a rare encoding.
		return unchanged, nil
	}
	if err != nil {
		return nil, fmt.Errorf(
			"image must be re-encoded (max_bytes=%d, got %d bytes) and decode failed: %w",
			opts.MaxBytes,
			len(data),
			err,
		)
	}

	// The new JPEG has no EXIF, so the pixels themselves must be upright. All
	// sizes below are upright ones; the pixels are turned after they are scaled,
	// because a full-size RGBA copy of a phone photo takes hundreds of megabytes.
	bounds := img.Bounds()
	srcW, srcH := uprightSize(bounds.Dx(), bounds.Dy(), orientation)
	if srcW == 0 || srcH == 0 {
		return nil, fmt.Errorf("image has invalid dimensions %dx%d", srcW, srcH)
	}

	targetW, targetH := scaleToMaxDimension(srcW, srcH, opts.MaxDimension)
	bestSize := 0
	bestW, bestH := targetW, targetH
	bestQuality := 0

	currentW, currentH := targetW, targetH
	for pass := 0; pass < maxScalePasses; pass++ {
		// Swapping the sides is its own inverse, so this gives the stored size.
		storedW, storedH := uprightSize(currentW, currentH, orientation)
		resized := orientUpright(resizeOntoWhite(img, storedW, storedH), orientation)
		for _, quality := range opts.JPEGQualities {
			encoded, err := encodeJPEG(resized, quality)
			if err != nil {
				return nil, fmt.Errorf("jpeg encode failed at quality=%d: %w", quality, err)
			}
			if bestSize == 0 || len(encoded) < bestSize {
				bestSize = len(encoded)
				bestW = currentW
				bestH = currentH
				bestQuality = quality
			}
			if len(encoded) <= opts.MaxBytes {
				return &PreparedImage{
					Data:                encoded,
					MIMEType:            "image/jpeg",
					OriginalBytes:       len(data),
					FinalBytes:          len(encoded),
					OriginalWidth:       srcW,
					OriginalHeight:      srcH,
					FinalWidth:          currentW,
					FinalHeight:         currentH,
					OriginalContentType: mimeType,
					Reencoded:           true,
				}, nil
			}
		}

		if currentW <= opts.MinDimension || currentH <= opts.MinDimension {
			break
		}

		nextW := int(float64(currentW) * opts.ScaleStep)
		nextH := int(float64(currentH) * opts.ScaleStep)
		if nextW < opts.MinDimension {
			nextW = opts.MinDimension
		}
		if nextH < opts.MinDimension {
			nextH = opts.MinDimension
		}
		if nextW == currentW && nextH == currentH {
			break
		}
		currentW, currentH = nextW, nextH
	}

	return nil, fmt.Errorf(
		"unable to optimize image below max_bytes=%d (smallest=%d, quality=%d, size=%dx%d, original_bytes=%d, original_size=%dx%d)",
		opts.MaxBytes,
		bestSize,
		bestQuality,
		bestW,
		bestH,
		len(data),
		srcW,
		srcH,
	)
}

func withDefaults(options PrepareOptions) PrepareOptions {
	opts := options
	if opts.MaxBytes <= 0 {
		opts.MaxBytes = defaultMaxBytes
	}
	if opts.MaxDimension <= 0 {
		opts.MaxDimension = defaultMaxDimension
	}
	if opts.MaxDownloadBytes <= 0 {
		opts.MaxDownloadBytes = defaultMaxDownloadBytes
	}
	if opts.MinDimension <= 0 {
		opts.MinDimension = defaultMinDimension
	}
	if opts.ScaleStep <= 0 || opts.ScaleStep >= 1 {
		opts.ScaleStep = defaultScaleStep
	}
	if len(opts.JPEGQualities) == 0 {
		opts.JPEGQualities = defaultJPEGQualities
	}
	if opts.HTTPClient == nil {
		opts.HTTPClient = &http.Client{Timeout: 30 * time.Second}
	}
	if opts.Retry.Attempts == 0 {
		opts.Retry = retry.Default
	}
	return opts
}

// storageStatusError is an answer of the storage without the image.
type storageStatusError struct {
	status     int
	retryAfter time.Duration
}

func (e *storageStatusError) Error() string { return fmt.Sprintf("status=%d", e.status) }

func downloadImage(ctx context.Context, imageURL string, options PrepareOptions) ([]byte, string, error) {
	for attempt := 1; ; attempt++ {
		body, contentType, err := downloadImageOnce(ctx, imageURL, options)
		if err == nil {
			return body, contentType, nil
		}
		var answer *storageStatusError
		var asked time.Duration
		passes := retry.ConnectionFailed(err)
		if errors.As(err, &answer) {
			passes, asked = retry.TransientStatus(answer.status), answer.retryAfter
		}
		if !passes || !options.Retry.Wait(ctx, attempt, asked) {
			return nil, "", err
		}
	}
}

func downloadImageOnce(ctx context.Context, imageURL string, options PrepareOptions) ([]byte, string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, imageURL, nil)
	if err != nil {
		return nil, "", fmt.Errorf("failed to create image download request: %w", s3.DownloadError(imageURL, err))
	}
	req.Header.Set("Accept", "image/*")

	// The storage answers itself. A redirect would lead to an address that
	// nobody checked, so it counts as an answer without the image.
	client := *options.HTTPClient
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := client.Do(req)
	if err != nil {
		return nil, "", fmt.Errorf("failed to download image %w", s3.DownloadError(imageURL, err))
	}
	defer resp.Body.Close()

	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return nil, "", fmt.Errorf("failed to download image %w", s3.DownloadError(imageURL, &storageStatusError{resp.StatusCode, retry.After(resp.Header)}))
	}

	reader := io.LimitReader(resp.Body, int64(options.MaxDownloadBytes)+1)
	body, err := io.ReadAll(reader)
	if err != nil {
		return nil, "", fmt.Errorf("failed to read downloaded image %w", s3.DownloadError(imageURL, err))
	}
	if len(body) > options.MaxDownloadBytes {
		return nil, "", fmt.Errorf("downloaded image exceeded max download bytes (%d)", options.MaxDownloadBytes)
	}

	return body, resp.Header.Get("Content-Type"), nil
}

func normalizeImageMIME(contentType string, detected string) string {
	ct := strings.ToLower(strings.TrimSpace(strings.Split(contentType, ";")[0]))
	if strings.HasPrefix(ct, "image/") {
		return ct
	}
	d := strings.ToLower(strings.TrimSpace(strings.Split(detected, ";")[0]))
	if strings.HasPrefix(d, "image/") {
		return d
	}
	return "application/octet-stream"
}

// decodeDimensions reads the size from the header and refuses an image with too
// many pixels. The size is 0x0 when the header cannot be read.
func decodeDimensions(data []byte) (int, int, error) {
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if errors.Is(err, png.UnsupportedError("dimension overflow")) {
		return 0, 0, fmt.Errorf("image has too many pixels: its size is too large to count, the limit is %d pixels", maxPixels)
	}
	if err != nil {
		return 0, 0, nil
	}
	if int64(cfg.Width)*int64(cfg.Height) > maxPixels {
		return 0, 0, fmt.Errorf("image has too many pixels: %dx%d, the limit is %d pixels", cfg.Width, cfg.Height, maxPixels)
	}
	return cfg.Width, cfg.Height, nil
}

func encodeJPEG(img image.Image, quality int) ([]byte, error) {
	if quality < 1 {
		quality = 1
	}
	if quality > 100 {
		quality = 100
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: quality}); err != nil {
		return nil, err
	}
	return cloneBytes(buf.Bytes()), nil
}

func scaleToMaxDimension(width int, height int, maxDimension int) (int, int) {
	if maxDimension <= 0 || (width <= maxDimension && height <= maxDimension) {
		return width, height
	}
	if width >= height {
		scaledH := int(float64(height) * float64(maxDimension) / float64(width))
		if scaledH < 1 {
			scaledH = 1
		}
		return maxDimension, scaledH
	}
	scaledW := int(float64(width) * float64(maxDimension) / float64(height))
	if scaledW < 1 {
		scaledW = 1
	}
	return scaledW, maxDimension
}

// resizeOntoWhite scales with nearest neighbor and paints transparent pixels
// onto white. JPEG has no transparency and would show them black.
func resizeOntoWhite(src image.Image, width int, height int) *image.RGBA {
	if width <= 0 {
		width = 1
	}
	if height <= 0 {
		height = 1
	}

	srcBounds := src.Bounds()
	srcW := srcBounds.Dx()
	srcH := srcBounds.Dy()
	if srcW == 0 || srcH == 0 {
		return image.NewRGBA(image.Rect(0, 0, width, height))
	}

	dst := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		srcY := srcBounds.Min.Y + (y*srcH)/height
		if srcY >= srcBounds.Max.Y {
			srcY = srcBounds.Max.Y - 1
		}
		for x := 0; x < width; x++ {
			srcX := srcBounds.Min.X + (x*srcW)/width
			if srcX >= srcBounds.Max.X {
				srcX = srcBounds.Max.X - 1
			}
			r, g, b, a := src.At(srcX, srcY).RGBA()
			white := 0xFFFF - a // the colors are already multiplied by alpha
			dst.SetRGBA(x, y, color.RGBA{
				R: uint8((r + white) >> 8),
				G: uint8((g + white) >> 8),
				B: uint8((b + white) >> 8),
				A: 0xFF,
			})
		}
	}
	return dst
}

func cloneBytes(data []byte) []byte {
	if len(data) == 0 {
		return nil
	}
	out := make([]byte, len(data))
	copy(out, data)
	return out
}
