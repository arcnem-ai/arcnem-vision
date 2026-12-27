package inference

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"
)

// deepseek_prediction.json and dots_prediction.json are public example runs on the
// Replicate pages of the two OCR models, and semantic_annotations.json has the first
// 12 annotations of the one of cjwbw/semantic-segment-anything. All three ran on the
// versions in the catalog.

func asJSON(t *testing.T, value any) string {
	t.Helper()
	encoded, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return string(encoded)
}

func recordedOutput(t *testing.T, name string) (output any) {
	t.Helper()
	var prediction struct {
		Output any `json:"output"`
	}
	if err := json.Unmarshal(fixture(t, name), &prediction); err != nil {
		t.Fatal(err)
	}
	return prediction.Output
}

func recordedFindings(t *testing.T) map[string][]Finding {
	t.Helper()
	segmentation, _, err := recordedSAM3(t, string(fixture(t, "sam3_masks.json.gz"))).segment(t, map[string]any{"text_prompt": "pillow"})
	if err != nil {
		t.Fatal(err)
	}
	var annotations any
	if err := json.Unmarshal(fixture(t, "semantic_annotations.json"), &annotations); err != nil {
		t.Fatal(err)
	}
	return map[string][]Finding{
		"sam3":     segmentation.Findings,
		"semantic": annotationFindings(annotations),
		"deepseek": deepseekFindings(recordedOutput(t, "deepseek_prediction.json")),
		"dots":     dotsFindings(recordedOutput(t, "dots_prediction.json"), Image{Width: 1280, Height: 1280}),
	}
}

// findings.json is what the recorded answers become. The API reads the same file in
// findings.test.ts, so the two sides cannot drift apart. After a wanted change, write
// it again with UPDATE_FINDINGS=1.
func TestRecordedAnswersGiveFindings(t *testing.T) {
	var got bytes.Buffer
	encoder := json.NewEncoder(&got)
	encoder.SetEscapeHTML(false)
	encoder.SetIndent("", "\t")
	if err := encoder.Encode(recordedFindings(t)); err != nil {
		t.Fatal(err)
	}
	if os.Getenv("UPDATE_FINDINGS") != "" {
		if err := os.WriteFile("testdata/findings.json", got.Bytes(), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if want := fixture(t, "findings.json"); !bytes.Equal(got.Bytes(), want) {
		t.Errorf("got %s\nwant %s", got.Bytes(), want)
	}
}

func TestOCRConfidenceLeavesOutTheCoordinates(t *testing.T) {
	findings := recordedFindings(t)["dots"]
	if len(findings) != 4 {
		t.Fatalf("got %d findings", len(findings))
	}
	// The words of the coordinates have a confidence near 0.
	for i, finding := range findings {
		if finding.Confidence == nil || *finding.Confidence < 0.55 {
			t.Errorf("block %d has confidence %v", i, finding.Confidence)
		}
	}

	output := recordedOutput(t, "dots_prediction.json").(map[string]any)
	output["word_confidences"] = []any{map[string]any{"word": "other", "confidence": 0.5}}
	if other := dotsFindings(output, Image{Width: 1280, Height: 1280}); other[0].Confidence != nil || other[0].Box == nil {
		t.Errorf("words of another text gave %+v", other[0])
	}
}

func TestOCRConfidenceWithAFullWidthSpace(t *testing.T) {
	findings := dotsFindings(map[string]any{
		"text": "[{\"bbox\":[0,0,4,3],\"category\":\"Text\",\"text\":\"合計\u30001200\"}]",
		"word_confidences": []any{
			map[string]any{"word": "[{\"bbox\":[0,0,4,3],\"category\":\"Text\",\"text\":", "confidence": 0.1},
			map[string]any{"word": "\"合計\u30001200\"", "confidence": 0.9},
			map[string]any{"word": "}]", "confidence": 0.1},
		},
	}, Image{Width: 8, Height: 6})
	if len(findings) != 1 || findings[0].Confidence == nil || *findings[0].Confidence != 0.9 {
		t.Errorf("got %s", asJSON(t, findings))
	}
}

func TestAnswersWithoutPlacesGiveNoFindings(t *testing.T) {
	for name, got := range map[string][]Finding{
		"free OCR":          deepseekFindings("SUNOCO\n\n515HADDON AVE"),
		"no text":           deepseekFindings(nil),
		"plain dots":        dotsFindings(map[string]any{"text": "Total  12"}, Image{Width: 8, Height: 6}),
		"cut-off layout":    dotsFindings(map[string]any{"text": `[{"bbox": [1, 2, 3, 4], "text": "a`}, Image{Width: 8, Height: 6}),
		"block without":     dotsFindings(map[string]any{"text": `[{"text": "a"}]`}, Image{Width: 8, Height: 6}),
		"picture only":      annotationFindings("https://example.com/mask.png"),
		"other segments":    annotationFindings(map[string]any{"segments": []any{}}),
		"unknown entries":   annotationFindings([]any{map[string]any{"name": "car"}}),
		"entries no object": annotationFindings([]any{"car"}),
	} {
		if got != nil {
			t.Errorf("%s: got %+v", name, got)
		}
	}
	for name, got := range map[string][]Finding{
		"no masks":       MaskResult{}.findings(),
		"no annotations": annotationFindings([]any{}),
		"empty layout":   dotsFindings(map[string]any{"text": "[]"}, Image{}),
	} {
		if got == nil || len(got) != 0 {
			t.Errorf("%s: got %#v, want an empty list", name, got)
		}
	}
}

func TestDeepseekBlocks(t *testing.T) {
	text := func(value string) *string { return &value }
	for name, tc := range map[string]struct {
		answer string
		want   []Finding
	}{
		"one object in two places": {
			`<|ref|>the teacher<|/ref|><|det|>[[0, 0, 999, 999], [0, 0, 111, 333]]<|/det|>`,
			[]Finding{
				{Kind: FindingArea, Label: "the teacher", Box: &[4]float64{0, 0, 1, 1}},
				{Kind: FindingArea, Label: "the teacher", Box: &[4]float64{0, 0, 111.0 / 999, 333.0 / 999}},
			},
		},
		"one text in two columns": {
			"<|ref|>text<|/ref|><|det|>[[0, 0, 333, 999], [666, 0, 999, 333]]<|/det|>\n**Total**  12\nEUR",
			[]Finding{{Kind: FindingText, Label: "text", Text: text("Total 12 EUR"), Box: &[4]float64{0, 0, 1, 1}}},
		},
		"broken places": {
			"<|ref|>text<|/ref|><|det|>[[0, 0, 33<|/det|>\nTotal",
			[]Finding{{Kind: FindingText, Label: "text", Text: text("Total")}},
		},
		"no size": {
			"<|ref|>text<|/ref|><|det|>[[5, 5, 5, 5]]<|/det|>\nTotal",
			[]Finding{{Kind: FindingText, Label: "text", Text: text("Total")}},
		},
	} {
		if got := deepseekFindings(tc.answer); !reflect.DeepEqual(got, tc.want) {
			t.Errorf("%s: got %s", name, asJSON(t, got))
		}
	}
}

func TestBoxesStayInThePicture(t *testing.T) {
	if got := fractionBox([4]float64{-10, 50, 110, 100}, 100, 100); got == nil || *got != [4]float64{0, 0.5, 1, 1} {
		t.Errorf("got %v", got)
	}
	for name, got := range map[string]*[4]float64{
		"unknown size": fractionBox([4]float64{0, 0, 1, 1}, 0, 0),
		"outside":      fractionBox([4]float64{200, 0, 300, 10}, 100, 100),
		"reversed":     fractionBox([4]float64{10, 0, 5, 10}, 100, 100),
	} {
		if got != nil {
			t.Errorf("%s: got %v", name, *got)
		}
	}
	if !strings.Contains(asJSON(t, newFinding("car", "", nil, nil)), `"text":null,"confidence":null,"box":null`) {
		t.Error("the stored finding leaves out what is not known")
	}
}
