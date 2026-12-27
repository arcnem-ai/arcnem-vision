package inference

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"time"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/arcnem-ai/arcnem-vision/models/shared/imageutil"
)

const (
	// SAM 3 itself works on 1008 pixels, and the model writes about 3 bytes for
	// each pixel of each mask. A larger image makes the answer larger, not better.
	sam3MaxDimension = 1024

	// Room for more than 150 masks of that size.
	sam3MaxResultBytes  = 512 * 1024 * 1024
	sam3DownloadTimeout = time.Minute
)

// replicateSAM3Segmenter runs vufinder/sam3 with one text prompt.
type replicateSAM3Segmenter struct {
	model *replicateModel
}

func newReplicateSAM3Segmenter(model *dbmodels.Model) (Segmenter, error) {
	runner, err := newReplicateModel(model, replicateDefaultTimeout)
	if err != nil {
		return nil, err
	}
	return &replicateSAM3Segmenter{model: runner}, nil
}

func (s *replicateSAM3Segmenter) Segment(ctx context.Context, image Image, params map[string]any) (*Segmentation, CallInfo, error) {
	prompt, err := textPrompt(params, "prompts")
	if err != nil {
		return nil, CallInfo{}, err
	}
	encodedPrompt, err := json.Marshal(map[string]string{"text": prompt})
	if err != nil {
		return nil, CallInfo{}, fmt.Errorf("failed to encode the text prompt: %w", err)
	}
	input := maps.Clone(params)
	delete(input, "text_prompt")
	input["prompts"] = []string{string(encodedPrompt)}
	input["visualize"] = true
	// These say how the answer looks, and masks reads this form only.
	input["split_output"] = true
	input["offset_masks"] = false
	input["concat_input"] = false
	input["backbone_output"] = false

	small, err := imageutil.PrepareImageBytes(image.Data, image.MIMEType, imageutil.PrepareOptions{
		MaxBytes:     imageMaxBytes,
		MaxDimension: sam3MaxDimension,
	})
	if err != nil {
		return nil, CallInfo{}, fmt.Errorf("failed to prepare the image for the model: %w", err)
	}
	image.Data, image.MIMEType = small.Data, small.MIMEType

	segmentation, info, err := segmentOnReplicate(ctx, s.model, image, input, func(ctx context.Context, output any) (*Segmentation, error) {
		return sam3Segmentation(ctx, output, prompt)
	})
	if err != nil {
		return nil, info, err
	}
	delete(segmentation.Input, "prompts")
	segmentation.Input["text_prompt"] = prompt
	return segmentation, info, nil
}

// sam3Segmentation downloads the masks and the picture of the one prompt.
func sam3Segmentation(ctx context.Context, output any, prompt string) (*Segmentation, error) {
	results, err := sam3Links(output, "results")
	if err != nil {
		return nil, err
	}
	if len(results) != 1 {
		return nil, fmt.Errorf("the model gave %d results for one prompt", len(results))
	}
	pictures, err := sam3Links(output, "visualizations")
	if err != nil {
		return nil, err
	}

	var masks []Mask
	if _, err := readURL(ctx, results[0], sam3DownloadTimeout, sam3MaxResultBytes, func(body io.Reader) (err error) {
		masks, err = readSAM3Masks(body, prompt)
		return err
	}); err != nil {
		return nil, fmt.Errorf("failed to read the masks: %w", err)
	}
	result := MaskResult{Masks: masks}
	segmentation := &Segmentation{Result: result, Findings: result.findings()}
	if len(pictures) == 0 {
		return segmentation, nil
	}
	segmentation.Overlay, err = downloadOverlay(ctx, pictures[0])
	return segmentation, err
}

func sam3Links(output any, field string) ([]string, error) {
	object, ok := output.(map[string]any)
	if !ok {
		return nil, fmt.Errorf("the model's output is no object: %T", output)
	}
	if object[field] == nil {
		return nil, nil
	}
	values, ok := object[field].([]any)
	if !ok {
		return nil, fmt.Errorf("%s in the model's output is no list: %T", field, object[field])
	}
	links := make([]string, len(values))
	for i, value := range values {
		if links[i] = asString(value); links[i] == "" {
			return nil, fmt.Errorf("%s in the model's output has an entry that is no link: %T", field, value)
		}
	}
	return links, nil
}

// readSAM3Masks reads a result file: masks, boxes in pixels and scores, each with
// one entry per object. It holds one mask at a time, because the whole file can
// have hundreds of megabytes.
func readSAM3Masks(body io.Reader, label string) ([]Mask, error) {
	decoder := json.NewDecoder(body)
	if err := expectDelim(decoder, '{'); err != nil {
		return nil, err
	}
	var encoded []*MaskRLE
	var boxes [][4]float64
	var scores []float64
	for decoder.More() {
		key, err := decoder.Token()
		if err != nil {
			return nil, err
		}
		switch key {
		case "masks":
			if err := expectDelim(decoder, '['); err != nil {
				return nil, err
			}
			for decoder.More() {
				var mask sam3Mask
				if err := decoder.Decode(&mask); err != nil {
					return nil, err
				}
				encoded = append(encoded, mask.rle)
			}
			err = expectDelim(decoder, ']')
		case "boxes":
			err = decoder.Decode(&boxes)
		case "scores":
			err = decoder.Decode(&scores)
		default:
			err = decoder.Decode(new(json.RawMessage))
		}
		if err != nil {
			return nil, err
		}
	}
	if err := expectDelim(decoder, '}'); err != nil {
		return nil, err
	}
	if len(boxes) != len(encoded) || len(scores) != len(encoded) {
		return nil, fmt.Errorf("the result has %d masks, %d boxes and %d scores", len(encoded), len(boxes), len(scores))
	}

	masks := make([]Mask, len(encoded))
	for i, rle := range encoded {
		if rle == nil || rle.Size != encoded[0].Size {
			return nil, errors.New("the masks of the result do not have one size")
		}
		height, width := float64(rle.Size[0]), float64(rle.Size[1])
		box := boxes[i]
		for side, length := range [4]float64{width, height, width, height} {
			box[side] = min(max(box[side]/length, 0), 1)
		}
		masks[i] = Mask{Label: label, Score: &scores[i], Box: &box, RLE: rle}
	}
	return masks, nil
}

func expectDelim(decoder *json.Decoder, want json.Delim) error {
	token, err := decoder.Token()
	if err != nil {
		return err
	}
	if token != want {
		return fmt.Errorf("the result has no %q where it must be", want.String())
	}
	return nil
}

// sam3Mask is one mask as the model writes it: a list with one list of rows of
// zeros and ones.
type sam3Mask struct{ rle *MaskRLE }

func (m *sam3Mask) UnmarshalJSON(data []byte) error {
	// The decoder has checked that data is one JSON value, so brackets match.
	pixels := make([]byte, 0, len(data)/2)
	depth, planes, height, width, rowStart := 0, 0, 0, 0, 0
	digit := false
	for _, char := range data {
		wasDigit := digit
		digit = false
		switch char {
		case ' ', '\t', '\n', '\r', ',':
		case '[':
			depth++
			switch depth {
			case 2:
				planes++
			case 3:
				rowStart = len(pixels)
			}
		case ']':
			if depth == 3 {
				if height == 0 {
					width = len(pixels)
				}
				if len(pixels)-rowStart != width {
					return errors.New("a mask has rows of different lengths")
				}
				height++
			}
			depth--
		case '0', '1':
			if depth != 3 || wasDigit {
				return errors.New("a mask is not a list of rows of zeros and ones")
			}
			digit = true
			pixels = append(pixels, char-'0')
		default:
			return errors.New("a mask is not a list of rows of zeros and ones")
		}
	}
	if planes != 1 || len(pixels) == 0 {
		return errors.New("a mask does not have one picture")
	}
	m.rle = encodeMask(pixels, height, width)
	return nil
}
