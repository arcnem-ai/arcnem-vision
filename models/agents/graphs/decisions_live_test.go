//go:build provider_live

package graphs

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/color"
	_ "image/jpeg"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
	"github.com/joho/godotenv"
)

const liveDecisionCostPerMillionInputTokens = 0.10

// Opt-in measurement: go test -tags provider_live ./graphs -run TestLiveDecisions -v
// It calls the OpenAI Decisions adapter directly, without the retry wrapper,
// so a provider error code stays visible.
func TestLiveDecisions(t *testing.T) {
	if env := os.Getenv("VISION_PROBE_ENV"); env != "" {
		if err := godotenv.Load(env); err != nil {
			t.Fatal(err)
		}
	}
	if os.Getenv("OPENAI_API_KEY") == "" {
		t.Fatal("OPENAI_API_KEY required for provider_live")
	}
	decider, err := clients.NewDecider("OPENAI", "gpt-6-luna", `{"decision_adapter":"openai_decisions"}`)
	if err != nil {
		t.Fatal(err)
	}

	imageDir := filepath.Join("..", "..", "..", "server", "packages", "db", "seed-images")
	entries, err := os.ReadDir(imageDir)
	if err != nil {
		t.Fatal(err)
	}
	images := map[string][]byte{}
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !(strings.HasSuffix(name, ".jpg") || strings.HasSuffix(name, ".png")) {
			continue
		}
		data, err := os.ReadFile(filepath.Join(imageDir, name))
		if err != nil {
			t.Fatal(err)
		}
		images[name] = data
		blurred, err := boxBlurPNG(data, 6)
		if err != nil {
			t.Fatalf("blur %s: %v", name, err)
		}
		images["blurred-"+strings.TrimSuffix(name, filepath.Ext(name))+".png"] = blurred
	}

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, ok := images[strings.TrimPrefix(r.URL.Path, "/")]
		if !ok {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write(data)
	}))
	defer server.Close()

	names := make([]string, 0, len(images))
	for name := range images {
		names = append(names, name)
	}
	sort.Strings(names)

	questions := []clients.DecisionQuestion{{
		Name:         "sharp",
		Type:         clients.DecisionQuestionPredicate,
		Instructions: "The image is in focus and its text or main subject is sharp enough to read.",
	}}
	fmt.Println("| image | sharp probability | latency ms | input tokens | cost USD |")
	fmt.Println("| --- | --- | --- | --- | --- |")
	totalTokens := 0
	for _, name := range names {
		ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
		dataURL, err := prepareImageDataURL(ctx, server.URL+"/"+name)
		if err != nil {
			cancel()
			t.Fatalf("prepare %s: %v", name, err)
		}
		startedAt := time.Now()
		result, err := decider.Decide(ctx, clients.DecisionRequest{ImageDataURL: dataURL, Questions: questions})
		latency := time.Since(startedAt)
		cancel()
		if err != nil {
			var apiErr *clients.DecisionAPIError
			if errors.As(err, &apiErr) {
				t.Fatalf("%s: status=%d code=%s", name, apiErr.HTTPStatusCode, apiErr.Code)
			}
			t.Fatalf("%s: %v", name, err)
		}
		if err := clients.ValidateDecisionResult(questions, result); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		tokens := result.Usage.InputTokens
		totalTokens += tokens
		fmt.Printf("| %s | %.3f | %d | %d | %.6f |\n", name, *result.Answers[0].Probability, latency.Milliseconds(), tokens, float64(tokens)*liveDecisionCostPerMillionInputTokens/1e6)
	}
	fmt.Printf("total input tokens %d, cost USD %.6f\n", totalTokens, float64(totalTokens)*liveDecisionCostPerMillionInputTokens/1e6)
}

// boxBlurPNG decodes an image and returns a PNG blurred with a box filter of
// the given radius, using only the standard image packages.
func boxBlurPNG(data []byte, radius int) ([]byte, error) {
	src, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	bounds := src.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	pass := func(read func(x, y int) [4]uint32, horizontal bool) [][4]uint32 {
		out := make([][4]uint32, width*height)
		for y := 0; y < height; y++ {
			for x := 0; x < width; x++ {
				var sum [4]uint32
				count := uint32(0)
				for d := -radius; d <= radius; d++ {
					sx, sy := x, y
					if horizontal {
						sx += d
					} else {
						sy += d
					}
					if sx < 0 || sy < 0 || sx >= width || sy >= height {
						continue
					}
					px := read(sx, sy)
					for i := range sum {
						sum[i] += px[i]
					}
					count++
				}
				for i := range sum {
					sum[i] /= count
				}
				out[y*width+x] = sum
			}
		}
		return out
	}
	first := pass(func(x, y int) [4]uint32 {
		r, g, b, a := src.At(bounds.Min.X+x, bounds.Min.Y+y).RGBA()
		return [4]uint32{r, g, b, a}
	}, true)
	second := pass(func(x, y int) [4]uint32 { return first[y*width+x] }, false)

	dst := image.NewRGBA64(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			px := second[y*width+x]
			dst.SetRGBA64(x, y, color.RGBA64{R: uint16(px[0]), G: uint16(px[1]), B: uint16(px[2]), A: uint16(px[3])})
		}
	}
	var out bytes.Buffer
	if err := png.Encode(&out, dst); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}
