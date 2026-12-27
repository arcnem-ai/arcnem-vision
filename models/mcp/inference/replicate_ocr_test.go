package inference

import "testing"

func TestNormalizeOCROutputDeepseekMarkdown(t *testing.T) {
	result, err := normalizeOCROutput(map[string]any{
		"markdown": "# Title\n\nURGENT notice",
	}, AdapterReplicateDeepseekMarkdown)
	if err != nil {
		t.Fatalf("normalizeOCROutput returned error: %v", err)
	}
	if result.Text != "# Title\n\nURGENT notice" {
		t.Fatalf("unexpected text: %q", result.Text)
	}
	if result.AvgConfidence != nil {
		t.Fatalf("expected nil confidence, got %v", *result.AvgConfidence)
	}
}

func TestNormalizeOCROutputDotsConfidence(t *testing.T) {
	result, err := normalizeOCROutput(map[string]any{
		"pages": []any{
			map[string]any{
				"text":       "Line one",
				"confidence": 0.84,
			},
			map[string]any{
				"text":       "Line two",
				"confidence": 91.0,
			},
		},
	}, AdapterReplicateDotsConfidence)
	if err != nil {
		t.Fatalf("normalizeOCROutput returned error: %v", err)
	}
	if result.Text != "Line one\n\nLine two" {
		t.Fatalf("unexpected text: %q", result.Text)
	}
	if result.AvgConfidence == nil {
		t.Fatal("expected confidence value")
	}
	if *result.AvgConfidence != 88 {
		t.Fatalf("expected avg confidence 88, got %d", *result.AvgConfidence)
	}
}

func TestExtractOCRTextFallsBackToArrays(t *testing.T) {
	text := extractOCRText([]any{
		map[string]any{"text": "First"},
		map[string]any{"content": "Second"},
	})
	if text != "First\n\nSecond" {
		t.Fatalf("unexpected text: %q", text)
	}
}
