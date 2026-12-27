package inference

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"image"
	"image/png"
	"io"
	"net/http"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"
)

// The files sam3_* in testdata are the public example run of vufinder/sam3 on its
// Replicate page, with the first of its three prompts. It ran on the model's first
// version; the pinned one added options that the adapter sets to the old answer.
// coco_mask.json is a mask that another public model encoded with COCO's own code.

func fixture(t *testing.T, name string) []byte {
	t.Helper()
	data, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(name, ".gz") {
		return data
	}
	reader, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	if data, err = io.ReadAll(reader); err != nil {
		t.Fatal(err)
	}
	return data
}

// sam3Host answers a call of SAM 3 with the recorded run, and keeps what it got.
type sam3Host struct {
	fakeReplicate
	masks    func() (int, io.Reader)
	uploaded []byte
	input    map[string]any
}

func (h *sam3Host) RoundTrip(r *http.Request) (*http.Response, error) {
	respond := func(status int, contentType string, body io.Reader) (*http.Response, error) {
		return &http.Response{StatusCode: status, Header: http.Header{"Content-Type": {contentType}}, Body: io.NopCloser(body), Request: r}, nil
	}
	switch {
	case strings.HasSuffix(r.URL.Path, "/prompt_0001.json"):
		status, body := h.masks()
		return respond(status, "application/json", body)
	case strings.HasSuffix(r.URL.Path, "/vis_0001.png"):
		return respond(http.StatusOK, "image/png", strings.NewReader("overlay-bytes"))
	case r.Method == http.MethodPost && r.URL.Path == "/v1/files":
		file, _, err := r.FormFile("content")
		if err != nil {
			return nil, err
		}
		if h.uploaded, err = io.ReadAll(file); err != nil {
			return nil, err
		}
	case r.Method == http.MethodPost:
		var body struct{ Input map[string]any }
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			return nil, err
		}
		h.input = body.Input
	}
	return h.fakeReplicate.RoundTrip(r)
}

func (h *sam3Host) segment(t *testing.T, params map[string]any) (*Segmentation, CallInfo, error) {
	t.Helper()
	t.Setenv("REPLICATE_API_TOKEN", testToken)
	real := http.DefaultTransport
	http.DefaultTransport = h
	defer func() { http.DefaultTransport = real }()
	var photo bytes.Buffer
	if err := png.Encode(&photo, image.NewGray(image.Rect(0, 0, 2048, 1536))); err != nil {
		t.Fatal(err)
	}
	segmenter, err := NewSegmenter(testModel("REPLICATE", "vufinder/sam3", "segmentation",
		`{"segmentation_adapter":"replicate_sam3","input_defaults":{"confidence_threshold":0.5},"price":{"usd":0.000975,"per":"second"}}`))
	if err != nil {
		t.Fatal(err)
	}
	return segmenter.Segment(context.Background(), Image{Name: "doc", Data: photo.Bytes(), MIMEType: "image/png"}, params)
}

func recordedSAM3(t *testing.T, masks string) *sam3Host {
	prediction := string(fixture(t, "sam3_prediction.json"))
	return &sam3Host{
		fakeReplicate: fakeReplicate{answers: []func() (int, string, error){says(http.StatusCreated, prediction)}},
		masks:         func() (int, io.Reader) { return http.StatusOK, strings.NewReader(masks) },
	}
}

func TestSAM3GivesTheCommonMaskResult(t *testing.T) {
	host := recordedSAM3(t, string(fixture(t, "sam3_masks.json.gz")))
	segmentation, info, err := host.segment(t, map[string]any{"text_prompt": " pillow ", "confidence_threshold": 0.4})
	if err != nil {
		t.Fatal(err)
	}

	wantInput := map[string]any{
		"image": testLink, "prompts": []any{`{"text":"pillow"}`}, "confidence_threshold": 0.4, "visualize": true,
		"split_output": true, "offset_masks": false, "concat_input": false, "backbone_output": false,
	}
	if !reflect.DeepEqual(host.input, wantInput) {
		t.Errorf("the model got %v, want %v", host.input, wantInput)
	}
	delete(wantInput, "image")
	delete(wantInput, "prompts")
	wantInput["text_prompt"] = "pillow"
	if !reflect.DeepEqual(segmentation.Input, wantInput) {
		t.Errorf("got the stored input %v, want %v", segmentation.Input, wantInput)
	}
	if sent, _, err := image.DecodeConfig(bytes.NewReader(host.uploaded)); err != nil || sent.Width != 1024 || sent.Height != 768 {
		t.Errorf("the model got an image of %dx%d, %v", sent.Width, sent.Height, err)
	}
	if segmentation.Overlay == nil || string(segmentation.Overlay.Data) != "overlay-bytes" || segmentation.Overlay.ContentType != "image/png" {
		t.Errorf("got overlay %+v", segmentation.Overlay)
	}
	if info.RequestID != "r1wdvm6p3srga0cyps1vb0345r" || info.Queue == nil || info.Queue.Round(time.Second) != 327*time.Second ||
		info.BilledQuantity != 8.969522924 || info.CostUSD == nil {
		t.Errorf("got %+v", info)
	}

	// The scores, and the pixels and limits of each mask, counted in the recorded
	// file with another program.
	want := []struct {
		score                          float64
		area, left, top, right, bottom int
	}{
		{0.9453125, 3639, 688, 616, 768, 689},
		{0.9453125, 1862, 223, 607, 305, 671},
		{0.94921875, 3612, 210, 622, 294, 688},
		{0.94140625, 1887, 669, 605, 756, 671},
		{0.94140625, 2690, 737, 641, 802, 698},
		{0.9375, 2550, 160, 643, 225, 698},
	}
	masks := segmentation.Result.(MaskResult).Masks
	if len(masks) != len(want) {
		t.Fatalf("got %d masks, want %d", len(masks), len(want))
	}
	for i, mask := range masks {
		if mask.Label != "pillow" || *mask.Score != want[i].score || mask.RLE.Size != [2]int{1024, 1024} {
			t.Errorf("mask %d: got %q, %v, %v", i, mask.Label, *mask.Score, mask.RLE.Size)
		}
		area, left, top, right, bottom := 0, 1024, 1024, 0, 0
		for at, pixel := range decodeMask(t, mask.RLE) {
			if pixel == 1 {
				x, y := at%1024, at/1024
				area, left, top, right, bottom = area+1, min(left, x), min(top, y), max(right, x), max(bottom, y)
			}
		}
		if got := [5]int{area, left, top, right, bottom}; got != [5]int{want[i].area, want[i].left, want[i].top, want[i].right, want[i].bottom} {
			t.Errorf("mask %d: got area and limits %v, want %+v", i, got, want[i])
		}
	}
	if got := *masks[0].Box; got != [4]float64{687.7742309570312 / 1024, 616.9904174804688 / 1024, 769.9335327148438 / 1024, 689.8040161132812 / 1024} {
		t.Errorf("got box %v, want fractions of the image", got)
	}
	stored, err := json.Marshal(segmentation.Result)
	if err != nil || len(stored) > 10_000 || !strings.HasPrefix(string(stored), `{"masks":[{"label":"pillow","score":0.9453125,"box":[0.67165`) {
		t.Errorf("got %d bytes of result, %v: %.200s", len(stored), err, stored)
	}
}

func TestSAM3WithoutTheObject(t *testing.T) {
	segmentation, _, err := recordedSAM3(t, `{"masks": [], "boxes": [], "scores": []}`).segment(t, map[string]any{"text_prompt": "whale"})
	if err != nil {
		t.Fatal(err)
	}
	if stored, _ := json.Marshal(segmentation.Result); string(stored) != `{"masks":[]}` {
		t.Errorf("got %s", stored)
	}
}

func TestSAM3AnswersThatCannotBeUsed(t *testing.T) {
	const mask = `[[[0, 1], [1, 1]]]`
	for name, tc := range map[string]struct{ body, code string }{
		"no JSON":           {`<html>`, codeInvalidAnswer},
		"no object":         {`[]`, codeInvalidAnswer},
		"no masks":          {`{"boxes": [[0, 0, 1, 1]], "scores": [0.5]}`, codeInvalidAnswer},
		"fewer scores":      {`{"masks": [` + mask + `], "boxes": [[0, 0, 1, 1]], "scores": []}`, codeInvalidAnswer},
		"cut-out masks":     {`{"masks": [` + mask + `, [[[1]]]], "boxes": [[0, 0, 1, 1], [0, 0, 1, 1]], "scores": [0.5, 0.5]}`, codeInvalidAnswer},
		"uneven rows":       {`{"masks": [[[[0, 1], [1]]]], "boxes": [[0, 0, 1, 1]], "scores": [0.5]}`, codeInvalidAnswer},
		"two planes":        {`{"masks": [[[[0]], [[1]]]], "boxes": [[0, 0, 1, 1]], "scores": [0.5]}`, codeInvalidAnswer},
		"not zero or one":   {`{"masks": [[[[0, 11]]]], "boxes": [[0, 0, 1, 1]], "scores": [0.5]}`, codeInvalidAnswer},
		"probabilities":     {`{"masks": [[[[0, 0.5]]]], "boxes": [[0, 0, 1, 1]], "scores": [0.5]}`, codeInvalidAnswer},
		"mask with no rows": {`{"masks": [[[]]], "boxes": [[0, 0, 1, 1]], "scores": [0.5]}`, codeInvalidAnswer},
		"null mask":         {`{"masks": [null], "boxes": [[0, 0, 1, 1]], "scores": [0.5]}`, codeInvalidAnswer},
		"ends early":        {`{"masks": [` + mask, codeInvalidAnswer},
	} {
		if _, info, err := recordedSAM3(t, tc.body).segment(t, map[string]any{"text_prompt": "pillow"}); ErrorCode(err) != tc.code || info.RequestID == "" {
			t.Errorf("%s: got %v of job %q, want code %q", name, err, info.RequestID, tc.code)
		}
	}

	// The links hold for an hour, so a file that cannot be fetched is another error.
	for name, masks := range map[string]func() (int, io.Reader){
		"gone": func() (int, io.Reader) { return http.StatusNotFound, strings.NewReader("") },
		"connection lost": func() (int, io.Reader) {
			return http.StatusOK, io.MultiReader(strings.NewReader(`{"masks": [`), brokenBody{})
		},
	} {
		host := recordedSAM3(t, "")
		host.masks = masks
		_, _, err := host.segment(t, map[string]any{"text_prompt": "pillow"})
		if ErrorCode(err) != codeResultUnavailable || strings.Contains(err.Error(), "prompt_0001") || !strings.Contains(err.Error(), "replicate.delivery") {
			t.Errorf("%s: got %v", name, err)
		}
	}

	for name, output := range map[string]string{
		"no results":   `{"results": null}`,
		"two results":  `{"results": ["https://replicate.delivery/1", "https://replicate.delivery/2"]}`,
		"no link":      `{"results": [1]}`,
		"no list":      `{"results": "https://replicate.delivery/1"}`,
		"other output": `"https://replicate.delivery/1"`,
	} {
		host := recordedSAM3(t, "")
		host.answers = []func() (int, string, error){says(http.StatusCreated, `{"id":"job-1","status":"succeeded","output":`+output+`}`)}
		if _, _, err := host.segment(t, map[string]any{"text_prompt": "pillow"}); ErrorCode(err) != codeInvalidAnswer {
			t.Errorf("%s: got %v", name, err)
		}
	}
}

type brokenBody struct{}

func (brokenBody) Read([]byte) (int, error) { return 0, errors.New("connection reset by peer") }

func TestMaskEncodingIsCOCOs(t *testing.T) {
	var recorded MaskRLE
	if err := json.Unmarshal(fixture(t, "coco_mask.json"), &recorded); err != nil {
		t.Fatal(err)
	}
	height, width := recorded.Size[0], recorded.Size[1]
	if got := encodeMask(decodeMask(t, &recorded), height, width); *got != recorded {
		t.Errorf("got %+v, want %+v", got, recorded)
	}
	for name, pixels := range map[string][]byte{"empty": {0, 0, 0, 0, 0, 0}, "full": {1, 1, 1, 1, 1, 1}, "corner": {1, 0, 0, 0, 0, 1}} {
		if got := decodeMask(t, encodeMask(pixels, 2, 3)); !bytes.Equal(got, pixels) {
			t.Errorf("%s: got %v, want %v", name, got, pixels)
		}
	}
}

func TestADownloadHasALimit(t *testing.T) {
	host := recordedSAM3(t, "0123456789")
	real := http.DefaultTransport
	http.DefaultTransport = host
	defer func() { http.DefaultTransport = real }()
	const link = "https://replicate.delivery/prompt_0001.json"
	if data, _, err := downloadURL(context.Background(), link, 10); err != nil || string(data) != "0123456789" {
		t.Errorf("got %q, %v", data, err)
	}
	if _, _, err := downloadURL(context.Background(), link, 9); ErrorCode(err) != codeResultUnavailable || !strings.Contains(err.Error(), "max bytes") {
		t.Errorf("got %v", err)
	}
}

// decodeMask is COCO's rleFrString and rleDecode, with the pixels row by row.
func decodeMask(t *testing.T, mask *MaskRLE) []byte {
	t.Helper()
	var runs []int
	for at := 0; at < len(mask.Counts); {
		value, shift := 0, 0
		for more := true; more; at++ {
			group := int(mask.Counts[at]) - 48
			value |= (group & 0x1f) << shift
			shift += 5
			more = group&0x20 != 0
			if !more && group&0x10 != 0 {
				value |= -1 << shift
			}
		}
		if len(runs) > 2 {
			value += runs[len(runs)-2]
		}
		runs = append(runs, value)
	}
	height, width := mask.Size[0], mask.Size[1]
	pixels := make([]byte, height*width)
	at := 0
	for i, run := range runs {
		for range run {
			pixels[at%height*width+at/height] = byte(i % 2)
			at++
		}
	}
	if at != len(pixels) {
		t.Fatalf("the runs cover %d of %d pixels", at, len(pixels))
	}
	return pixels
}
