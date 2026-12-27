package inference

import (
	"bytes"
	"context"
	"image"
	"image/png"
	"math"
	"os"
	"testing"
)

// The two calls cost less than $0.001. They have their own setting, so that a
// GEMINI_API_KEY in the environment does not make every test run pay.
func TestGoogleWithARealKey(t *testing.T) {
	key := os.Getenv("TEST_GEMINI_KEY")
	if key == "" {
		t.Skip("TEST_GEMINI_KEY is not set")
	}
	t.Setenv("GEMINI_API_KEY", key)
	var picture bytes.Buffer
	if err := png.Encode(&picture, image.NewGray(image.Rect(0, 0, 320, 240))); err != nil {
		t.Fatal(err)
	}

	model := googleTestModel(googleTestConfig)
	dimension := int32(768)
	model.EmbeddingDim = &dimension
	embedder, err := NewEmbedder(model)
	if err != nil {
		t.Fatal(err)
	}
	for kind, embed := range map[string]func() ([]float64, CallInfo, error){
		"image": func() ([]float64, CallInfo, error) {
			return embedder.EmbedImage(context.Background(), Image{Name: "black", Data: picture.Bytes(), MIMEType: "image/png"})
		},
		"text": func() ([]float64, CallInfo, error) {
			return embedder.EmbedText(context.Background(), "a black picture")
		},
	} {
		values, info, err := embed()
		if err != nil {
			t.Fatalf("%s after %s: %v", kind, info.Duration, err)
		}
		t.Logf("%s: duration=%s billed=%g %s", kind, info.Duration, info.BilledQuantity, info.BilledUnit)
		var squares float64
		for _, value := range values {
			squares += value * value
		}
		if len(values) != 768 || math.Abs(squares-1) > 0.01 {
			t.Errorf("%s: a vector of %d numbers with the length %g, want 768 and 1", kind, len(values), math.Sqrt(squares))
		}
		if info.BilledQuantity == 0 {
			t.Errorf("%s: the answer names no tokens", kind)
		}
	}
}
