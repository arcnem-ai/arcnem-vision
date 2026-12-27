package inference

import "testing"

func TestATextPromptGivesAMaskResult(t *testing.T) {
	params := map[string]any{"text_prompt": "pillow", "confidence_threshold": 0.4}
	replicate := recordedSAM3(t, string(fixture(t, "sam3_masks.json.gz")))

	segmentation, _, err := replicate.segment(t, params)
	if err != nil {
		t.Fatal(err)
	}
	result, ok := segmentation.Result.(MaskResult)
	if !ok || len(result.Masks) == 0 {
		t.Fatalf("got %T %+v, want a MaskResult with masks", segmentation.Result, segmentation.Result)
	}
	if mask := result.Masks[0]; mask.Label != "pillow" || mask.Score == nil || mask.Box == nil || mask.RLE == nil {
		t.Errorf("got mask %+v", mask)
	}
	if segmentation.Input["text_prompt"] != "pillow" || segmentation.Input["prompt"] != nil || segmentation.Input["prompts"] != nil {
		t.Errorf("got the stored input %v", segmentation.Input)
	}
	if segmentation.Overlay == nil {
		t.Error("no picture")
	}
	if len(params) != 2 {
		t.Errorf("an adapter changed the input_params: %v", params)
	}
}

func TestSAM3NeedsATextPrompt(t *testing.T) {
	const missing = "the segmentation model needs a text_prompt in input_params: a short name of what to find"
	for name, tc := range map[string]struct {
		params map[string]any
		reason string
	}{
		"none":     {nil, missing},
		"empty":    {map[string]any{"text_prompt": " "}, missing},
		"not text": {map[string]any{"text_prompt": 3}, missing},
		"only the model's own": {map[string]any{"prompt": "sofa", "prompts": []any{`{"text":"sofa"}`}},
			missing},
		"both": {map[string]any{"text_prompt": "pillow", "prompt": "sofa", "prompts": []any{`{"text":"sofa"}`}},
			"the segmentation model takes a text_prompt in input_params, not prompts"},
	} {
		replicate := recordedSAM3(t, "")
		if _, _, err := replicate.segment(t, tc.params); ErrorCode(err) != codeInvalidInput || err.Error() != tc.reason || len(replicate.requests) != 0 {
			t.Errorf("%s: got %v after %d requests", name, err, len(replicate.requests))
		}
	}
}
